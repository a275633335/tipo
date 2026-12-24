# ADR 0003：安全边界、CSP、权限与本地资源加载

状态：已采纳（2026-12-24）

## 决策

1. **Capability 最小化**（`src-tauri/capabilities/default.json`）：
   - 启用 `core:event:default`（前后端事件通信）、`core:window:allow-close`、`core:window:allow-set-title`、`core:window:allow-start-dragging`；
   - 启用 `dialog:allow-open`、`dialog:allow-save`、`dialog:allow-confirm`、`dialog:allow-message`；
   - 启用 `opener:allow-open-url`（外部链接在系统浏览器打开）；
   - **不启用**通用 `fs` 插件、不启用 `shell` 插件（除 opener 受控打开 URL 外禁止任何子进程执行）、不开放宽泛 `assetProtocol` 全盘读取。
2. **CSP**（`tauri.conf.json`）：
   - `default-src 'self'`
   - `script-src 'self'`（禁止内联脚本与 `eval`；Mermaid 使用 `securityLevel: 'strict'`，在打包产物中验证其 DOMPurify 清理路径无需 `unsafe-eval`）
   - `style-src 'self' 'unsafe-inline'`（KaTeX 渲染元素内联样式与 Mermaid SVG 内部样式所需；脚本仍严格禁止内联）
   - `img-src 'self' data: blob: local-img: http://local-img.localhost https: http:` —— 远程图片 src 只有用户点击“加载远程图片”后才写入 DOM，且编辑器 NodeView 默认不创建远程 `<img>` 加载，未点击时网络请求为零
   - `font-src 'self' data:`、`connect-src ipc: http://ipc.localhost`、`object-src 'none'`、`base-uri 'self'`、`frame-ancestors 'none'`
   - 生产 `devUrl` 与前端路由无外链脚本；无遥测、无后台请求。
3. **本地图片自定义协议 `local-img`**：
   - Rust `register_uri_scheme_protocol("local-img", ...)` 处理请求。
   - 路径规范化（`fs::canonicalize` 解析符号链接与 `..`），必须位于当前会话授权根目录（当前文档所在目录及其 `assets/` 子目录，即文档目录 canonical path 本身）之内，否则 403。
   - 仅允许图片扩展名（`.png/.jpg/.jpeg/.gif/.webp/.bmp/.svg`？SVG 可含脚本 —— **禁止直接内联渲染不可信 SVG 为可执行文档**；自定义协议响应带 `Content-Security-Policy: script-src 'none'` 与 `X-Content-Type-Options: nosniff`，或直接把 SVG 走 `<img>`（浏览器 `<img>` 加载 SVG 本身禁脚本），同时响应头加 `Content-Security-Policy: default-src 'none'; script-src 'none'` 双保险）。文件大小上限 50MB，防 OOM。
4. **富文本粘贴与 HTML 安全**：
   - Milkdown/ProseMirror DOMParser 仅解析 schema 已声明节点，未知标签剥离，不执行 `<script>`；
   - 链接 URL 过滤函数 `sanitizeHref`：允许相对路径、`#`、`http:`、`https:`、`mailto:`，拒绝 `javascript:`、`vbscript:`、`file:`、`data:text/html` 等；图片 `src` 拒绝 `javascript:`，远程 `http(s)` 走延迟加载占位；
   - 自定义 NodeView 中所有文档派生文本一律用 `textContent` 写入，绝不拼接 `innerHTML`（KaTeX `renderToString` 输出与 Mermaid `securityLevel:'strict'` 产出的受信清理后 SVG 除外，并严格限制仅在该组件内）。
5. **文件关联与外部打开**：
   - `tauri.conf.json` `bundle.fileAssociations` 注册 `md` / `markdown`（`public.plain-text` / `public.markdown` UTI，非主角色 Editor，非默认抢占）；
   - Rust 处理 macOS `RunEvent::Opened { urls }` 与启动 CLI 参数（Windows/Linux 双击关联文件会作为 argv 传入）；
   - 所有从外部传入的路径仅用于“请求打开文档”，在打开前仍经过用户当前未保存状态确认流程，不自动写入任何数据。
6. **快捷键与系统菜单**：
   - 应用级动作（新建/打开/保存/另存为/查找/替换/源码/大纲/主题）由原生菜单 accelerator 触发，经 Rust `on_menu_event` 统一 `emit("menu-action", id)` 到前端处理；前端在 Tauri 运行环境中**不再重复监听这些组合键的 keydown**，仅做 `event.preventDefault()` 兜底（若需要），从而彻底避免“系统菜单 + DOM 双触发”。
   - 编辑器内动作（撤销/重做/粗体/斜体）由 ProseMirror keymap 处理，原生 Edit 菜单相应项不绑定冲突 accelerator（使用无 accelerator 的菜单项通过事件派发同一 ProseMirror 命令），避免 ProseMirror 历史栈与 WebView 原生 undo 冲突。
   - 所有自研键盘逻辑第一行判断 `event.isComposing || event.keyCode === 229` 直接放行。

## 后果

- 即便恶意 Markdown 包含 `<script>`、外链图片、`javascript:` 链接、Mermaid `click` 回调或 `../` 路径穿越，也无法执行脚本、静默联网、越界读文件或绕过保存确认。
