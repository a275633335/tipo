# Markdown Editor

**TIPO** 是一款轻量级 Markdown 桌面编辑器（参考 Typora 的所见即所得体验），基于 **Tauri 2 + Rust + TypeScript + Vite（原生 DOM/CSS）+ Milkdown（ProseMirror）**。

设计取舍优先级：**编辑正确性与数据安全 > 启动速度与交互流畅度 > 排版品质 > 功能数量**。产品范围严格以根目录《[Markdown_Editor_Development.md](Markdown_Editor_Development.md)》为唯一依据：不做知识库、文件夹树、双向链接、图谱、插件市场、AI、云同步、账号、数据库、协同编辑、多标签页、PDF 导出。

---

## 下载编译好的安装包（v0.1.0）

> 以下 v0.1.0 为改名前发布的历史安装包，因此下载文件名仍为 `Markdown-Editor-...`；后续版本的构建产物与安装包名称统一使用 **TIPO**。

全部平台的可执行程序与安装包已上传到 GitHub Releases（无需自己编译即可安装）：

**下载页**：[github.com/a275633335/tipo/releases/tag/v0.1.0](https://github.com/a275633335/tipo/releases/tag/v0.1.0)

| 平台 | 文件 | 直接下载 | 说明 |
|---|---|---|---|
| macOS（Apple Silicon / M 系列芯片） | `Markdown-Editor-v0.1.0-macos-arm64.dmg` | [下载 DMG](https://github.com/a275633335/tipo/releases/download/v0.1.0/Markdown-Editor-v0.1.0-macos-arm64.dmg) | 打开后拖进“应用程序”安装 |
| macOS（免安装压缩包） | `Markdown-Editor-v0.1.0-macos-arm64.zip` | [下载 ZIP](https://github.com/a275633335/tipo/releases/download/v0.1.0/Markdown-Editor-v0.1.0-macos-arm64.zip) | 解压得到 `.app` 双击运行 |
| Windows x64 安装程序 | `Markdown-Editor-v0.1.0-windows-x64-setup.exe` | [下载 Setup EXE](https://github.com/a275633335/tipo/releases/download/v0.1.0/Markdown-Editor-v0.1.0-windows-x64-setup.exe) | NSIS 安装器，创建开始菜单入口并注册 `.md` 文件关联 |
| Windows x64 单文件可执行程序 | `Markdown-Editor-v0.1.0-windows-x64.exe` | [下载 EXE](https://github.com/a275633335/tipo/releases/download/v0.1.0/Markdown-Editor-v0.1.0-windows-x64.exe) | 免安装直接运行的 `.exe`（需系统自带/安装 WebView2 Runtime） |

- 本安装包未使用 Apple / 商业代码签名证书（macOS 为本地 ad-hoc 签名）：macOS 首次打开若提示未验证开发者，右键选择“打开”；Windows SmartScreen 提示时点击“仍要运行”。
- Windows `.exe` 由 `.github/workflows/release-windows.yml` 在 GitHub `windows-latest` 真机上以 MSVC 原生编译并打包，发布前已在 Windows 上通过 Vitest 单元测试与 Rust 文件安全测试（含 `MoveFileExW` 原子替换测试）。如需重新构建，可在仓库 Actions 页面手动运行 `release-windows` 工作流。

---

## 1. 构建与运行前置条件

### 通用依赖

- **Node.js**：建议 `>= 22.12`（Vite 8 要求 `^20.19 || >=22.12`）。本项目实测 `Node v24.18.0` + `npm 12.0.2`。
- **Rust stable**：要求 `rustc >= 1.92`（Tauri `2.13.1` 的 MSRV 为 1.92）。本项目实测 `rustc 1.100.1 / cargo 1.100.1`。
  - 官方推荐通过 [rustup](https://rustup.rs) 安装：
    ```bash
    curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
    ```
  - 本项目开发机使用 Homebrew `brew install rustup`，工具代理路径为 `/opt/homebrew/opt/rustup/bin`；若 shell 找不到 `cargo`/`rustc`，请加入 PATH：
    ```bash
    export PATH="/opt/homebrew/opt/rustup/bin:$PATH"
    # 若在国内网络直连 static.rust-lang.org 很慢，可临时用镜像加速工具链安装：
    # RUSTUP_DIST_SERVER=https://mirrors.ustc.edu.cn/rust-static rustup default stable
    ```
- **锁定文件**：仓库已提交 `package-lock.json` 与 `src-tauri/Cargo.lock`，依赖版本均精确锁定并经过实测。

### 各平台 Tauri 2 前置条件

| 平台 | 前置依赖 | 本仓库实测状态 |
|---|---|---|
| **macOS** | Xcode Command Line Tools：`xcode-select --install`（含 clang / 链接器 / macOS SDK，系统自带 WKWebView，无需额外安装浏览器内核） | **已实测**（macOS 27.3.1 arm64，Apple M2 Pro 16GB） |
| **Windows** | Microsoft C++ Build Tools（Visual Studio Build Tools 勾选“使用 C++ 的桌面开发”）+ 系统 WebView2 Runtime（Windows 10/11 通常已内置） | **GitHub `windows-latest` 原生 MSVC 编译与打包通过**，Vitest 与 Rust 文件安全测试在 Windows 上通过；GUI 人工交互尚未在 Windows 桌面运行 |
| **Linux** | Debian/Ubuntu 系示例：`sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev librsvg2-dev patchelf build-essential curl wget file libxdo-dev libssl-dev`（其它发行版对应 Tauri 2 `webkit2gtk-4.1` 包组） | 未实机编译验证 |

### 关于 `.cargo/config.toml` 镜像配置

本仓库 `.cargo/config.toml` 将 `crates-io` 替换为稀疏镜像 `sparse+https://rsproxy.cn/index/`（开发机实测官方 `static.crates.io` 下载约 75KB/s，镜像快数十倍）。Cargo 仍会按索引中的 **SHA-256 校验和**核对包完整性，信任模型不变。若在海外网络希望直连官方 crates.io，删除 `.cargo/config.toml`（或设置独立 `CARGO_HOME`）即可。

---

## 2. 常用命令

```bash
# 安装锁定依赖
npm install

# 启动桌面开发模式（自动启动 Vite + 编译并运行 Tauri 窗口）
npm run tauri dev

# 构建 Release 安装包（macOS 产出 .app 与 .dmg，位于 src-tauri/target/release/bundle/）
npm run tauri build
```

测试与质量验证命令：

```bash
# TypeScript 严格类型检查（覆盖 src、单元测试与 e2e 测试）
npm run typecheck

# 前端/内核单元测试（Vitest：会话、保存协调、往返 AST 门禁、真实磁盘语料、大纲、URL 安全、模态框等）
npm test

# Rust 文件安全/原子替换/冲突/恢复草稿/图片/自定义协议越界防护测试
npm run test:rust

# 浏览器端到端测试（Playwright 同时跑 WebKit 与 Chromium 两个引擎，各 25 个用例）
npx playwright install webkit chromium-headless-shell   # 首次需要
npm run test:e2e

# 先执行 npm run build，再验证 CodeMirror/KaTeX/Mermaid/refractor 不进入首屏同步闭包
npm run build && npm run verify:chunks

# 一键性能实测（自动打 Release 包 → 测量 → 恢复干净构建并生成性能报告）
npm run perf
```

> 首次从命令行运行 `npm run tauri dev` 或 `cargo` 命令前，确保 `cargo`/`rustc` 在 PATH 中（macOS 默认 rustup 在 `~/.cargo/bin`；Homebrew rustup 在 `/opt/homebrew/opt/rustup/bin`）。

---

## 3. 功能概览（对应规范 P0 / P1）

### P0

- **窗口与分辨率自适应**：启动窗口按当前显示器物理尺寸约 68% 宽 × 80% 高自适应并居中（兼顾 1920×1080 1080p 与 2560×1440 2K 及 125%/150% 系统缩放），支持自由缩放与最大化；正文保持 800px 最大阅读宽度居中。
- **本地文件管理**：新建、打开（系统对话框、冷启动 CLI 参数、macOS `RunEvent::Opened` 文件关联、拖入单个文件）、保存、另存为；支持 `.md`、`.markdown`、中文/空格路径。侧边栏「文件」页签展示最近打开记录（按打开时间倒序持久化记忆，点击已移动或删除的文件时自动移除该记录）。
- **所见即所得编辑**：Milkdown 原生 TS 集成，直接编辑渲染正文；支持标题 H1–H6、段落、粗斜体、删除线、有序/无序/任务列表（复选框点击切换并可撤销）、引用、分隔线、链接、图片、表格（Tab/Shift+Tab 导航）、行内代码、围栏代码块（Prism/refractor 高亮按需加载 + 语言标识 + 复制按钮）。
- **文档大纲**：左侧默认 240px（「文件 / 大纲」双页签，粗下划线页签样式），分隔线可拖拽调宽（记忆宽度），可手动显隐；窄窗口（<900px）自动收起；从 ProseMirror 节点树（可视化）或 remark AST（源码模式）提取 H1–H6（**不用正则扫文本**，代码块内 `#` 不会误判）；重复标题按节点位置区分；点击跳转不抢占编辑器焦点、不移动光标；滚动正文联动高亮；支持折叠/展开；标题编辑后防抖 80ms 更新。
- **精美排版与主题**：配色与布局参照 Typora（16px / 行高 1.6；浅色正文 `#FFFFFF/#333333`、侧栏 `#FAFAFA`、边框 `#E8E8E8`、状态栏分隔线 `#DDDDDD`；深色正文 `#1E1E1E/#E0E0E0`、侧栏 `#191919`、边框 `#2D2D2D`；链接色 `#4183C4` / `#5CA0E8`）。默认跟随系统，顶栏一键切换明暗主题并在 `localStorage` 记忆。原生桌面窗口使用原生标题栏与系统菜单（Windows/Linux 菜单为「文件 / 编辑 / 视图 / 帮助」，含「帮助 → 关于 TIPO」），不重复显示 WebView 顶栏；无原生菜单的浏览器环境显示回退顶栏与内嵌菜单栏，明暗主题一键切换；底栏左置 `<` 大纲显隐与 `</>` 源码模式切换图标，右侧显示编码、保存状态与字数/行数。无常驻格式工具栏、无 Ribbon、无装饰性文档卡片；浮层与弹窗采用液态玻璃/毛玻璃材质（半透明折射模糊、高光描边，菜单、关于弹窗、Toast 胶囊与悬浮玻璃查找条，兼容 prefers-reduced-transparency 降级）。
- **自动保存与恢复**：
  - 有路径且修改的文档停止输入 **800ms** 后自动保存；未命名文档不自动弹保存框，而是写入恢复草稿。
  - 写入失败、冲突或外部变更时同样保留恢复副本；关闭/退出时确保待保存完成或弹窗确认。
  - 启动时检测到未清理恢复草稿，提示“恢复最新草稿 / 丢弃这些草稿 / 暂不处理”。
- **冲突与编码安全**：SHA-256 磁盘指纹乐观并发控制，外部修改时拒绝静默覆盖并暂停自动保存，提供 **重新加载（自动先备份本地修改）/ 另存为 / 确认覆盖**。只读/非 UTF-8（含 UTF-16）明确报错拒绝覆盖。保留 UTF-8 BOM 和 LF/CRLF，并保留原文件末尾换行约定。
- **快捷键**：原生菜单单一通道派发应用级快捷键，ProseMirror 处理编辑器级快捷键，组合期间（`isComposing` / `keyCode === 229`）不拦截。

### P1

- **源码模式**：CodeMirror 6 + Markdown 高亮，完全通过动态 `import()` 按需加载；双向切换保留文本与近似滚动/光标位置，并明确提示两种模式的撤销历史相互独立。源码切回可视化前执行往返安全检测，不通过则自动回退源码保护原文。
- **查找替换**：当前文档内前后跳转（Enter / Shift+Enter）、匹配高亮、区分大小写切换、替换当前、全部替换（单次事务，一次撤销即可全部恢复；在源码模式下同样单次事务可撤销）。快捷键 `Cmd/Ctrl+F`、`Cmd+Option+F`（Win/Linux `Ctrl+H`）。
- **数学公式与 Mermaid**：
  - KaTeX（`0.19.1`）按需加载渲染行内 `$...$` 与块级 `$$...$$`；双击公式可在弹窗中编辑 LaTeX；解析失败局部显示错误与源码，不阻断其余编辑。
  - Mermaid（`13.0.0`）仅在存在 `mermaid` 代码块时按需加载，`securityLevel: 'strict'` 防脚本注入；预览与源码同时可见（支持折叠/展开源码）；语法错误仅局部提示并保留源码。
- **图片与链接安全**：
  - 粘贴图片保存到文档所在目录的 `assets/` 下（文件名带时间戳与原子序号并用 `create_new` 排他创建，绝不覆盖同名文件），插入相对路径 `assets/...`；未命名文档先引导选择保存位置。
  - 本地图片通过自研 `local-img` 协议加载，Rust 端校验 canonical 路径必须在当前文档目录内（拦截 `../`、符号链接逃逸与非图片文件）。
  - **远程图片默认零网络请求**：显示占位提示与“加载远程图片”按钮，用户点击后才创建远程 `<img src>`。
  - 链接仅允许 `http(s):` / `mailto:` / 相对路径；`Cmd/Ctrl+点击` 或键盘焦点下 `Enter` 经 `plugin-opener` 在系统外部打开，WebView 自身永不跳转。

### 往返与原文保护（双层机制）

1. **块级源码保留（`preserveSourceCtx = true`）**：Milkdown 7.27 的块级源码保留序列化器在未编辑文档上返回逐字节原文；局部编辑时未触碰的块也保留原始 Markdown 字符串（如 Setext 标题、`*` 列表、参考式链接），只有变更块被重新序列化且经内置重解析校验。
2. **打开与切换门禁（`assessRoundtrip`）**：基于 `remark-parse + remark-gfm + remark-frontmatter + remark-math` 的 AST 语义比较（规范化引用链接、脚注编号等纯格式差异，检查节点类型、嵌套与 `lang/meta/url/alt/align/checked` 等语义属性）。若标准序列化会改变结构（例如把 `strong(link)` 重排为 `link(strong)`），默认以**源码模式**打开并显示保护横幅，同时提供“仍尝试可视化编辑”的显式用户选择按钮。
3. **大文档分级审计（>200K 字符）**：为保持大文档首开流畅，超过 200K 字符的文档先以 `preserveSource` 保护挂载到可视化模式立即可编辑，全量 AST 往返审计在后台异步完成：若发现风险且用户尚未编辑会自动切到源码保护原文；若用户已输入则绝不覆盖其修改，仅提供显式切换选择。
4. **写盘与内存解耦**：未编辑时 `isDirty` 为 false，任何自动保存、关闭保存都不会触碰磁盘。

---

## 4. 快捷键一览

| 操作 | macOS | Windows / Linux | 触发通道 |
|---|---|---|---|
| 新建 / 打开 / 保存 | Cmd+N / Cmd+O / Cmd+S | Ctrl+N / Ctrl+O / Ctrl+S | 原生菜单 → `menu-action` |
| 另存为 | Cmd+Shift+S | Ctrl+Shift+S | 原生菜单 → `menu-action` |
| 查找 | Cmd+F | Ctrl+F | 原生菜单 → `menu-action` |
| 替换 | Cmd+Option+F | Ctrl+H | 原生菜单 → `menu-action` |
| 撤销 / 重做 | Cmd+Z / Cmd+Shift+Z | Ctrl+Z / Ctrl+Y（兼容 Ctrl+Shift+Z） | ProseMirror / CodeMirror keymap |
| 粗体 / 斜体 | Cmd+B / Cmd+I | Ctrl+B / Ctrl+I | ProseMirror keymap |
| 切换源码模式 | Cmd+/ | Ctrl+/ | 原生菜单 → `menu-action` |
| 显隐大纲 | Cmd+Shift+O | Ctrl+Shift+O | 原生菜单 → `menu-action` |

---

## 5. 目录与架构

```text
src/
  main.ts                     # 应用入口（仅挂载 Tauri 桥接的真实桌面控制器）
  app/                        # 布局、主题、原生菜单桥、生命周期与总控制器
    controller.ts             # AppController：会话/编辑器/大纲/冲突/恢复/模式/搜索协调
    tauriBridge.ts            # Tauri invoke / listen / dialog / opener 适配
    bridge.ts                 # AppBridge 接口（依赖注入边界）
    theme.ts                  # 主题偏好持久化与跟随系统
    layout.ts                 # 原生 DOM 外壳与横幅构造
  editor/                     # Milkdown 适配、节点视图、命令、搜索、图片粘贴
    editor.ts                 # MarkdownEditor 封装
    presentation.ts           # 代码块/Mermaid/图片 NodeView、链接安全、异步高亮
    math.ts                   # 自定义 math_inline / math_block + 按需 KaTeX
    searchPlugin.ts           # ProseMirror 查找替换装饰与单事务替换
    searchModel.ts            # 跨行内标记的字面量匹配位置映射
    imagePaste.ts             # 剪贴板图片拦截与插入
    markdownCore.ts           # 官方插件统一组装
    headless.ts               # enableView(false) 无头往返引擎
  source/
    sourceEditor.ts           # CodeMirror 6 源码模式 + 查找替换 StateField（仅动态 import）
  outline/                    # 标题提取（PM 树 / remark AST）、树状态、侧栏面板
  document/                   # DocumentSession、SaveCoordinator、compatibility、urlSafety
  components/                 # 模态框（modal.ts）与查找栏（findBar.ts）等少量原生组件
  styles/                     # tokens.css / base.css / typography.css
  types/                      # IPC 与会话共享类型
src-tauri/
  src/
    lib.rs                    # Tauri Builder、最小命令、自定义协议、关闭/退出拦截、文件关联队列
    file_ops.rs               # UTF-8/BOM/EOL 解码检测、SHA-256 指纹、原子安全写入
    recovery.rs               # 恢复草稿原子存取、ID 防路径穿越、损坏文件隔离
    assets.rs                 # 粘贴图片保存到 assets/ 且防同名覆盖
    protocol.rs               # local-img 协议路径/符号链接/扩展名校验与百分号解码
    menu.rs                   # 原生菜单（App / 文件 / 编辑 / 视图）与 menu-action 映射
    dev_smoke.rs              # 仅 debug 构建（cfg(debug_assertions)）的真窗口冒烟驱动
  capabilities/default.json   # 最小权限清单
  tauri.conf.json             # 窗口、CSP、fileAssociations、bundle 配置
tests/
  corpus/                     # 真实磁盘 Markdown 往返语料（8 份，含 BOM/CRLF 二进制语料）
  unit/                       # Vitest 单元与语料测试
  e2e/                        # Playwright WebKit + Chromium 内核与应用集成测试
  scripts/                    # 分包延迟加载校验等工具脚本
docs/
  adr/                        # ADR 0001–0004（技术选型、数据安全、权限协议、菜单快捷键与对话框）
  plans/                      # 总体路线图与各阶段验收项
  reports/                    # M0 报告、测试报告与性能实测报告
```

数据流（规范 3.2）：
`本地文件 → cmd_read_markdown_file (Rust 解码/指纹) → DocumentSession → Milkdown / CodeMirror → getMarkdown() / getText() → SaveCoordinator（串行、revision 快照、800ms 防抖） → cmd_write_markdown_file（Rust 指纹校验 + 同目录临时文件 fsync + rename / MoveFileExW）`。

---

## 6. 关键依赖版本（全部实测锁定）

| 依赖 | 版本 | 说明 |
|---|---|---|
| `tauri` (Rust) / `tauri-build` | `2.13.1` / `2.8.1` | Tauri 2 最新稳定线（crates.io `latest` 为 3.0.0-alpha，已避开） |
| `@tauri-apps/api` / `@tauri-apps/cli` | `2.13.0` / `2.13.1` | 与 Tauri 2.13 对应 |
| `tauri-plugin-dialog` / `@tauri-apps/plugin-dialog` | `2.9.0` / `2.9.0` | Rust 与 JS 同版本锁定 |
| `tauri-plugin-opener` / `@tauri-apps/plugin-opener` | `2.7.3` / `2.7.3` | Rust 与 JS 同版本锁定 |
| `@milkdown/*` 全家 | `7.27.0` | 精确版本统一，无 React/Vue/Crepe 包装 |
| `codemirror` / `@codemirror/lang-markdown` | `6.0.2` / `6.5.3` | 仅在源码模式异步分包 |
| `katex` | `0.19.1` | 按需加载；并通过 `overrides` 统一 `remark-math` 传递依赖中的旧版 katex，`npm audit` 为 0 漏洞 |
| `mermaid` | `13.0.0` | 按需加载，`securityLevel: 'strict'` |
| `refractor` | `5.0.0` | Prism 语法引擎，异步加载后以 decoration 应用，不重置撤销栈 |
| `remark-math` / `remark-parse` / `remark-gfm` | `6.0.0` / `11.0.0` / `4.0.1` | AST 解析与数学扩展 |
| `typescript` / `vite` / `vitest` | `5.9.3` / `8.4.6` / `5.1.2` | Vite 8 使用 Rolldown 1.6 |
| `playwright` | `1.66.1` | WebKit 2413 与 Chromium 1260 双引擎测试 |

更多关键决策见：

- [ADR 0001：技术栈、包选型与锁定版本](docs/adr/0001-tech-stack-and-versions.md)
- [ADR 0002：文档会话、无损打开与原子安全保存](docs/adr/0002-document-safety-and-roundtrip.md)
- [ADR 0003：安全边界、CSP、权限与本地资源](docs/adr/0003-security-and-capabilities.md)
- [ADR 0004：快捷键、原生菜单、对话框与文件关联](docs/adr/0004-keyboard-menu-and-dialogs.md)

---

## 7. 已知限制（如实说明）

1. **跨模式撤销历史不互通**：源码模式与可视化模式的撤销栈相互独立。每次跨模式切换以当前文本建立目标模式的新实例与干净撤销基线；切换时界面会提示该限制。单模式内的撤销/重做完全正常。
2. **混合换行文件保存策略**：含 LF 与 CRLF 混杂（或孤立 CR）的文件，未编辑时原字节不变；一旦编辑并保存，统一转换为文件中占多数的换行格式（平局用 LF），并在状态栏以 `混合换行→统一为LF/CRLF` 明示。
3. **保守往返安全门禁**：对标准序列化会改变 AST 嵌套顺序的内容（如粗体包裹链接 `[**文字**](url)` 会被规范化为链接包裹粗体 `**[文字](url)**`），默认进入源码模式保护原文，界面提供显式按钮让用户在知情后选择可视化编辑。Milkdown 7.27 实测已支持代码围栏 meta、脚注多段/代码块、GFM 表格与 YAML front matter 的无损往返（见 `tests/corpus` 与报告）。
4. **原始 HTML 在可视化模式下以源码文本显示**：Milkdown 的 `html` 节点默认将 HTML 源码作为普通文本渲染（不解析执行标签），因此 `<script>` 等原始 HTML 安全且原样保留，但 HTML 标签本身不以富样式呈现；需要直接编辑 HTML 时可用源码模式。
5. **跨平台验证程度**：macOS arm64 完成真机编译、打包与自动化测试；Windows x64 已在 GitHub `windows-latest` 原生 MSVC 完成 Release 编译、NSIS 打包以及 Vitest 与 Rust 文件安全测试通过（GUI 交互未在 Windows 桌面人工运行）；Linux 尚未实机编译。
6. **中文物理输入法人工复核**：自动化测试覆盖合成 CompositionEvent 全生命周期及 `keyCode=229` 组合键拦截；不同第三方中文输入法（搜狗/微信键盘等）的候选框浮层行为建议在目标机器上用系统拼音与常用输入法各做一次人工输入确认。

## 8. 实测摘要与报告索引

以下均为本机（Mac14,9 Apple M2 Pro 16GB，macOS 27.3.1）真实实测数据，完整口径与原始 JSON 见报告：

| 指标 | 目标 | 实测 | 结果 |
|---|---|---|---|
| 冷启动（进程独立启动） | P50 ≤ 1s / P95 ≤ 1.5s | 进程 spawn→就绪 P50 **400.11ms** / P95 **422.79ms** | ✅ |
| 安装包体积 | 尽量 ≤ 10MB | DMG **3.87MB**；.app **5.72MB（5.45MiB）** | ✅ |
| 空闲内存 | 尽量 ≤ 120MB（注明口径） | Physical footprint 合计中位数 **114.9 MiB**（RSS 加总口径 216.98 MiB，含共享库重复映射，已在报告详述） | footprint 口径 ✅ / RSS 加总口径 ❌ |
| 100KB 输入延迟 | P95 ≤ 50ms | P95 **34ms** | ✅ |
| 1MB 纯文本独立冷进程打开 | ≤ 2s | P50 **1555ms** / P95 **1565ms**（5 次） | ✅ |
| 大纲更新 | ≤ 200ms | P95 **176.2ms** | ✅ |

交付构建产物位置：
- DMG 安装包：`src-tauri/target/release/bundle/dmg/TIPO_0.1.0_aarch64.dmg`
- macOS `.app`：`src-tauri/target/release/bundle/macos/TIPO.app`

报告与证据：
- [M0 技术验证报告（含真实 Tauri 窗口冒烟结果）](docs/reports/M0-report.md)
- [测试报告（单元、Rust、双引擎 E2E 与第 8 节逐项覆盖）](docs/reports/test-report.md)
- [性能实测报告（自动生成）](docs/reports/performance-report.md) ｜ [原始测量数据 JSON](docs/reports/perf-results.json)
- [真实 Tauri WKWebView 冒烟原始报告 JSON](docs/reports/tauri-smoke-report.json)
