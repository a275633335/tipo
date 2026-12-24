# 测试与验收报告（M0–M4）

> 最终全量测试时间：2026-12-24 23:43　｜　所有结论均取自实际运行的测试日志与真实进程输出。

## 1. 最终自动化测试执行汇总

| 测试层 | 命令 | 结果 | 退出码 |
|---|---|---|---|
| TypeScript 严格类型检查（含单元测试与全部 e2e TS） | `npm run typecheck`（`tsc --noEmit`） | 0 错误 | 0 |
| 前端单元与真实语料测试 | `npm test`（Vitest 5.1.2） | **61 passed / 61**（11 个测试文件） | 0 |
| Rust 文件安全与系统集成测试 | `cargo test`（在 `src-tauri` 下执行） | **14 passed / 14**（`file_ops` 11 项 + `recovery_assets` 3 项） | 0 |
| 浏览器端到端测试 | `npx playwright test` | **70 passed / 70**（用时 44.9s） | 0 |
| 生产构建与延迟加载分包校验 | `npm run build && npm run verify:chunks` | 通过（首屏同步 chunk 仅 1 个，无 `modulepreload` 预加载重型库） | 0 |
| npm 依赖安全审计 | `npm audit` | found 0 vulnerabilities | 0 |

### Playwright 双引擎分布

Playwright 1.66.1 在 **WebKit build 2413**（模拟 macOS WKWebView 内核）与 **Chromium 1260**（Windows WebView2 同源内核）两个浏览器引擎上各跑 **35** 个用例，共 **70** 个：

| 测试文件 | 每引擎用例数 | 覆盖内容 |
|---|---:|---|
| `tests/e2e/m0-kernel.spec.ts` | 5 | 挂载渲染零脚本错误；中文输入法组合事件与 `keyCode=229` 防误触；表格渲染、Tab/Shift+Tab 导航与撤销；Cmd+Z / Cmd+Shift+Z 历史栈；`preserveSource` 未编辑逐字节与局部编辑保留 |
| `tests/e2e/app-p0-p1.spec.ts` | 20 | 冷启动文件关联/CLI 打开与未编辑字节不变；BOM/CRLF 编辑保存；另存为；只读/写入失败保留内存与草稿；外部冲突三种处理；800ms 自动保存与崩溃恢复；UTF-16 拒绝；未保存切换确认；拖入过滤；保守 AST 门禁与显式覆盖；大纲完整交互与延迟；主题记忆与令牌；CM6 延迟加载验证与双向切换；查找替换与单次撤销（两种模式）；KaTeX/Mermaid 按需与防注入；远程图片零请求与链接安全；任务列表勾选与撤销；图片粘贴落盘不覆盖 |
| `tests/e2e/edge-cases.spec.ts` | 8 | Markdown 输入规则转换；跨段落选区加粗与 HTML/纯文本粘贴；恶意 `<script>`/`onerror`/`<iframe>` 零执行且源码保留；长代码行/宽表格横向滚动不撑破版面；IME 组合期间拒绝切换模式；只读标记与丢弃草稿分支；连续快速保存串行最新快照；跳级大纲与滚到底部章节高亮 |
| `tests/e2e/large-safety.spec.ts` | 2 | >200K 字符大文档分级门禁：常规大文档首开可视化且后台审计后保持 clean；含风险结构大文档后台审计自动切源码保护原文（原文逐字相等且不 dirty） |

## 2. 真实 Tauri 窗口（macOS WKWebView + Rust IPC）实测

在 `npm run tauri dev` 启动的真实桌面应用中完成自动化端到端冒烟，结果 `pass: true`（原始报告：[tauri-smoke-report.json](tauri-smoke-report.json)）：

- 中文与空格路径文件经 CLI/文件关联通道打开，原生窗口标题更新为 `外部 冒烟文档.md — Markdown Editor`；
- `local-img://` 自定义协议加载真实本地 PNG 成功；远程图片未产生任何网络请求；
- KaTeX 与 Mermaid 在 WKWebView 内按需渲染成功；CodeMirror 6 延迟分包加载与双向切换成功；
- 编辑 → Rust 原子写入保存成功；原生菜单事件 `menu-action` 驱动主题切换成功；
- 外部修改冲突下 Rust `cmd_write_markdown_file` 拒绝旧指纹非强制覆盖（返回 `conflict`），点击“确认覆盖”后真实磁盘字节更新正确。

## 3. 规范第 8 节逐项覆盖对照

| 规范验收维度 | 覆盖情况 | 主要证据位置 |
|---|---|---|
| 空文件、新建、另存为、中文/空格路径 | 已测（Rust + E2E） | `src-tauri/tests/file_ops.rs`、`app-p0-p1.spec.ts` |
| 只读文件、写入失败、外部修改、快速连续保存、异常退出恢复 | 已测（Rust 权限位 0o444 实测 + E2E + 真窗口 IPC） | `file_ops.rs`、`saveCoordinator.test.ts`、`app-p0-p1.spec.ts`、`edge-cases.spec.ts` |
| 中英文混排、中文输入法、标题/列表/任务/表格/代码块、跨段落选区、撤销重做、复制粘贴 | 已测（双引擎浏览器事件 + PM 事务） | `m0-kernel.spec.ts`、`edge-cases.spec.ts`、输入规则测试 |
| 未编辑字节不变、语义一致、front matter / HTML / BOM / CRLF 不静默丢失 | 已测（8 份真实磁盘语料含二进制 BOM+CRLF 语料） | `tests/corpus/`、`tests/unit/corpus.test.ts` |
| 大纲重复标题、跳级、改名、代码块伪标题、点击跳转、滚动联动 | 已测（单测 + 双引擎 E2E） | `outline.test.ts`、`outlineNav.test.ts`、大纲 E2E |
| UI 明暗主题、窄窗口、长代码行、宽表格、中文排版 | 已测 + 截图人工复核（deviceScaleFactor=2） | 主题/窄窗/宽内容 E2E；截图复核发现并修复了任务复选框插件挂载、表格自滚动与底部滚动高亮三处真实问题 |
| 恶意 HTML、危险链接、路径越界、Mermaid 注入、远程默认不加载 | 已测 | `edge-cases.spec.ts` XSS 测试、`urlSafety.test.ts`、`recovery_assets.rs`、Mermaid 注入 E2E |
| 性能指标 | 已实测（第 6 节全部指标） | [performance-report.md](performance-report.md) |

## 4. 代码规模与复杂度预算（规范第 9.3 条参考）

- 前端自研 TypeScript（不含测试与锁文件）：约 **4836** 行；
- 产品 Rust（不含 dev-only `dev_smoke.rs` 与可选 `perf_probe.rs`）：约 **1066** 行；
- 前端 CSS：约 **1207** 行；
- 合计产品 TS + Rust（不含 CSS）约 **5,902** 行，略高于 3,000–5,000 参考上限约 18%。规范注明该预算“仅作为控制复杂度的参考，不作为硬性验收指标”；未借新增代码扩展规范外功能，后续可将格式化与搜索/面板等独立辅助模块继续精简。

## 5. 未能在本环境自动化覆盖的事项（如实列出）

1. **原生窗口像素截图**：终端未获 macOS 屏幕录制权限（`screencapture` 返回 `could not create image`），原生窗口像素外观未截图；已用 CoreGraphics 确认真实窗口尺寸 1080×760，并用 WKWebView 内 `eval` 核实 DOM 与渲染，另以 Playwright WebKit 双主题截图（2x DPR）完成视觉人工复核。
2. **第三方物理输入法候选窗交互**：自动化使用标准 CompositionEvent 生命周期与 `keyCode=229` 组合键模拟，建议交付后在真机上用 macOS 自带拼音及常用第三方输入法做人工输入确认。
3. **Windows / Linux 实机编译**：本机为 macOS arm64，Windows（`MoveFileExW`）与 Linux WebKitGTK 代码路径已实现但未在对应操作系统上实际构建运行。
