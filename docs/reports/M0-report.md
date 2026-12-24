# M0 技术验证报告

> 验证日期：2026-12-24

## 1. 验证环境

| 项目 | 实测值 |
|---|---|
| 硬件 | Mac14,9 · Apple M2 Pro（arm64）· 16 GB 内存 |
| 操作系统 | macOS 27.3.1 (26C91) |
| 编译器 CLT | Apple clang 21.0.0 (`/Library/Developer/CommandLineTools`) |
| Node.js / npm | v24.18.0 / 12.0.2 |
| Rust / Cargo | 1.100.1 (`rustc 1.100.1 20ddd0171 2026-11-25`)，经 Homebrew `rustup` 安装 stable 工具链 |
| Tauri | Rust `tauri 2.13.1` / `tauri-build 2.8.1`；JS `@tauri-apps/api 2.13.0` / `@tauri-apps/cli 2.13.1` |
| Milkdown | 7.27.0 全家族统一精确版本（commonmark/gfm/core/transformer/utils/history/listener/clipboard/indent/frontmatter） |
| 其它锁定版本 | TypeScript 5.9.3、Vite 8.4.6（Rolldown 1.6）、Vitest 5.1.2、refractor 5.0.0、katex 0.19.1、mermaid 13.0.0、codemirror 6.0.2、remark-math 6.0.0 |
| 浏览器内核验证 | Playwright 1.66.1 自带 **WebKit build 2413**（模拟 macOS WKWebView 内核行为）与真实 Chromium |

> 说明：M0 内核级自动测试在 Playwright WebKit（引擎级 WebKit）执行；macOS 系统 WKWebView **真实 Tauri 窗口**已在 M1 完成后补做完整端到端冒烟（见 2.6 节），结果 `pass: true`。

## 2. 关键验证结果

### 2.1 中文输入法（WebKit 实测通过）

测试：`tests/e2e/m0-kernel.spec.ts`「中文输入法组合期间不破坏组合状态、不触发 Mod-B 格式命令，结束后文本完整且可撤销」

- 在真实 `.ProseMirror` contenteditable 上派发 `compositionstart` → 修改 DOM 文本 → `compositionupdate` → `beforeinput(insertCompositionText, isComposing=true)` → `input` 序列：
  - 组合期间 `editor.isComposing()` 返回 `true`；
  - 组合期间派发 `Meta+B` 且 `keyCode=229`、`isComposing=true`：未触发加粗，序列化文本不含 `**`；
  - `compositionend` 后 `isComposing()` 恢复 `false`，正文只含 1 次“你好”（无重复上屏字符）。
- 配套保护：`preset-gfm` 内置 `prosemirror-safari-ime-span`；`setMarkdown` 宏默认 `deferWhileComposing: true`（输入法组合中切文件/同步外部内容会延迟到组合结束）；应用全局键盘拦截统一检查 `isComposing || keyCode === 229`。
- 风险：合成 CompositionEvent 验证 DOM 事件与状态机路径，真实物理拼音输入法（搜狗/系统拼音）候选框交互仍建议在真机 WKWebView 中人工复核（列入 M4 人工验收清单）。

### 2.2 GFM 表格（WebKit 实测通过）

- 表格渲染为真实 `<table><thead><tr><th>` 结构；
- 单元格内输入文本后 `Cmd+Z` 精确撤销单元格文本且不破坏表格结构；
- `Tab` 跳到下一单元格（`cellIndex` 改变），`Shift+Tab` 回到原单元格（Milkdown GFM `table` keymap 原生支持）。

### 2.3 撤销/重做（WebKit 实测通过）

- `Cmd+Z` 回退文本输入，`Cmd+Shift+Z` 重做恢复；
- 代码高亮插件采用常驻 decoration plugin + 异步加载后 meta transaction 刷新装饰，**不调用 `state.reconfigure`**，因此不会重置撤销历史栈（已在 ADR 0001 记录原因并弃用 `plugin-prism` 包壳）。

### 2.4 Markdown 往返序列化（Node 无头 5 项 + WebKit 实测 5 项全通过）

- 开启 `preserveSourceCtx: true` 后，含 Setext 标题、`~~~` 围栏、参考式链接、行尾双空格硬换行、连续空行的原始 Markdown 未编辑序列化 **逐字节相等**（`expect(out).toBe(original)` 通过）。
- 在 WebKit 真实视图下修改最后一个段落，序列化结果中未触碰的 Setext 标题、`*` 列表、尾随双空格段保留原样，修改段正确包含新文本。
- 关闭 `preserveSource` 的纯序列化往返：GFM 表格、任务列表、脚注、front matter、数学（自定义节点 + remark-math）、Mermaid 代码块经 AST 语义比较器 `assessRoundtrip` 判定 `safe = true`，原因列表为空。
- 负面语料：段落丢失、脚注丢失、代码块 `meta` 丢失、链接 URL 改变、表格对齐改变、数学内容改变、HTML 块丢失均被 `assessRoundtrip` 判定 `safe = false` 并给出中文原因。

### 2.5 文件安全与恢复（Rust 实测 14 项全通过）

`cargo test` 在真实临时文件系统上执行通过：
- 空文件读写、中文+空格路径；
- UTF-8 BOM + CRLF 原样保留（读回字节级相等、编辑后保持 BOM/CRLF）；
- 混合换行检测 `mixed` 与多数派 `preferredEol`；
- UTF-16 与非 UTF-8 字节拒绝打开且原字节不动；
- 外部修改冲突检测拒绝静默覆盖，`force=true` 显式覆盖后指纹更新；
- 文件被外部删除后的 `expected` 冲突返回 `current: None`；
- 只读文件（0o444）即使 `force=true` 也拒绝且目录无 `.tmp` 残留；
- Unix 权限（0o640）在原子替换后保留；
- 30 次连续链式指纹写入无冲突且磁盘最终为最新快照；
- 恢复草稿 CRUD、路径穿越拒绝、损坏 JSON 不阻塞其余草稿恢复；
- 粘贴图片连续 25 次写入不覆盖同名文件、扩展名白名单拦截；
- `local-img` 协议拒绝 `../` 越界、符号链接越界与非图片扩展。

### 2.6 macOS 系统 WKWebView 真实 Tauri 窗口冒烟（已完成）

通过 `npm run tauri dev` 启动真实原生窗口（label `main`，原生尺寸 1080×760 居中），在真实 WKWebView 内运行正式前端控制器并通过 Tauri `invoke` 调用真实 Rust 命令，自动化结果存于 `docs/reports/tauri-smoke-report.json`（`pass: true`）：
- CLI 参数中文+空格路径 `/tmp/md-tauri-smoke/外部 冒烟文档.md` 成功打开，原生窗口标题变为 `外部 冒烟文档.md — Markdown Editor`；
- `local-img://localhost/...` 自定义协议在 WKWebView 中真实加载 32×32 PNG（`naturalWidth=32`）；远程图片零网络请求；
- KaTeX 与 Mermaid 在 WKWebView 内按需加载渲染成功，`window` 无错误事件；
- 编辑后 `saveInteractive()` 经 Rust 原子写保存落盘并清除 dirty；CodeMirror 6 源码切换与切回均保留文本；
- Rust 发送 `menu-action: toggleTheme` 事件使前端真实切换主题；
- 制造“本地未保存修改 + 磁盘外部修改”冲突：弹出冲突横幅、状态显示“外部修改冲突”，直接用 IPC 以旧 expected 指纹调用 `cmd_write_markdown_file`（force=false）被 Rust 拒绝返回 `kind: conflict`；点击“确认覆盖”按钮后磁盘写入本地内容且不含外部冲突文本。

> 说明：macOS TCC 屏幕录制权限未授予终端，`screencapture` 报 `could not create image`，因此未伪造原生窗口像素截图；真实窗口尺寸与 DOM/渲染状态由 CoreGraphics 列表与 WKWebView `eval` 直接核实。

## 3. 测试执行摘要

- `npm test`（Vitest）：6 个测试文件，**33 passed / 0 failed**。
- `npx playwright test --project=webkit`：M0 内核 **5 passed / 0 failed**（真实 WebKit 进程）。
- `cargo test`：11 + 3 = **14 passed / 0 failed**。
- `npx tsc --noEmit`：通过（0 错误）。
- `npm audit`：**found 0 vulnerabilities**（通过 `overrides` 将 `katex` 统一为 `0.19.1` 消除传递依赖告警）。

## 4. 依赖与工程风险记录

1. **Milkdown 7.27 源码保留的前提**：`preserveSource` 依赖 `remarkSegments` 按顶层块切片；当文档块无法稳定区分时 Milkdown 内部会回退整篇序列化（源码中 `console.warn` 一次）。因此打开时仍保留 `assessRoundtrip` 门禁兜底，未触碰文件另由 `session.isDirty` 禁止写盘双保险。
2. **下载网络限制**：本机直连 `static.rust-lang.org` / `crates.io` 极慢（实测 ~25–75KB/s），已在 `.cargo/config.toml` 配置 rsproxy 镜像并在文档说明 `RUSTUP_DIST_SERVER` 镜像用法，保证构建可复现。
3. **Milkdown 部分 API 约定**（已在 ADR 0001 记录）：`$remark`/`$nodeSchema` 需 deep flatten；自定义 slice 需 `ctx.inject` 且注册顺序先于读取者；`fileAssociations` 不接受 `uti`/`conformingTo`。

## 5. 下一阶段（M1/M2）任务

- 窗口外壳（原生菜单、极简顶栏、状态栏、大纲侧栏、排版令牌与明暗主题）；
- Tauri IPC 文件读写接入 `DocumentSession` + `SaveCoordinator`；
- 新建/打开/另存为/关闭确认、系统文件关联与拖入单文件、恢复草稿提示；
- 自动保存、外部修改检测与冲突三选一；
- 大纲树交互与滚动联动、主题记忆、真机 `npm run tauri dev` 窗口冒烟验证。
