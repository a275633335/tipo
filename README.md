<p align="center">
  <img src="src-tauri/icons/128x128.png" width="96" alt="TIPO Logo" />
</p>

# TIPO

**TIPO** 是一款轻量级 Markdown 桌面编辑器，提供接近 Typora 的所见即所得写作体验，界面简洁、启动轻快，并注重原文保护与文件安全。

- **所见即所得 + 源码双模式**：默认直接编辑渲染后的排版；也可以一键切换到高亮的 Markdown 源码模式。
- **本地优先，隐私安全**：文件保存在你自己的电脑上，无账号、无云同步；远程图片默认不联网加载。
- **界面清爽**：无常驻格式工具栏、无 Ribbon、无文档卡片，支持明暗主题与液态玻璃浮层效果。
- **数据不易丢**：自动保存、崩溃恢复草稿、外部修改冲突保护与安全覆盖确认。

技术栈：Tauri 2 · Rust · TypeScript · Milkdown (ProseMirror) · CodeMirror 6 · KaTeX · Mermaid

---

## 下载与安装

当前最新构建：**v0.1.0-tipo.5.3**（包含新图标、Typora 风格界面、玻璃浮层与 1080p / 2K 自适应）。

- 本版本下载页：[GitHub Releases - v0.1.0-tipo.5.3](https://github.com/a275633335/tipo/releases/tag/v0.1.0-tipo.5.3)
- 全部历史版本：[Releases 列表](https://github.com/a275633335/tipo/releases)

| 平台 | 下载文件 | 安装 / 运行方式 |
|---|---|---|
| Windows x64 | [TIPO-0.1.0-windows-x64-setup.exe](https://github.com/a275633335/tipo/releases/download/v0.1.0-tipo.5.3/TIPO-0.1.0-windows-x64-setup.exe) | NSIS 安装程序，自动创建开始菜单入口并关联 `.md` 文件 |
| macOS（Apple Silicon / M 系列芯片） | [TIPO-0.1.0-macos-arm64.dmg](https://github.com/a275633335/tipo/releases/download/v0.1.0-tipo.5.3/TIPO-0.1.0-macos-arm64.dmg) | 打开镜像，将 `TIPO.app` 拖入「应用程序」 |
| macOS 免安装压缩包 | [TIPO-0.1.0-macos-arm64.app.zip](https://github.com/a275633335/tipo/releases/download/v0.1.0-tipo.5.3/TIPO-0.1.0-macos-arm64.app.zip) | 解压得到 `TIPO.app` 直接运行 |
| macOS 原始可执行文件 | [TIPO-0.1.0-macos-arm64-exec](https://github.com/a275633335/tipo/releases/download/v0.1.0-tipo.5.3/TIPO-0.1.0-macos-arm64-exec) | 终端先执行 `chmod +x` 后再运行（日常推荐用 `.app`） |
| Linux（Ubuntu 24.04 x86_64） | [TIPO-0.1.0-linux-amd64.deb](https://github.com/a275633335/tipo/releases/download/v0.1.0-tipo.5.3/TIPO-0.1.0-linux-amd64.deb) | 执行 `sudo apt install ./TIPO-0.1.0-linux-amd64.deb` |

> **安装提示**：
> - 安装包未使用商业代码签名证书：Windows 出现 SmartScreen 提示时点击「更多信息 → 仍要运行」；macOS 首次打开请在「应用程序」中右键 `TIPO.app` 选择「打开」。若 macOS 提示应用已损坏，可在终端执行 `xattr -dr com.apple.quarantine /Applications/TIPO.app`。
> - Windows 安装后若任务栏或快捷方式短暂仍显示旧图标，刷新桌面或重启资源管理器即可。
> - 每个 Release 页面均附带 `SHA256SUMS.txt` 校验文件，可在下载后核对文件完整性。

---

## 使用指南

### 界面布局

```text
┌──────────────────────────────────────────────────────────┐
│ [图标] 文档名.md - TIPO                        — □ ×     │  ← 原生标题栏
│ 文件   编辑   视图   帮助                                 │  ← 系统菜单栏
├────────────────┬─────────────────────────────────────────┤
│  文件  │ 大纲  │                                         │
│ ──────┼───────┤          正文编辑区（800px 居中）          │
│  大纲标题 /    │                                         │
│  最近打开文件  │                                         │
│                │                                         │
│                │                         ┌─────────────┐ │
│                │                         │ 悬浮查找栏   │ │
├────────────────┴─────────────────────────────────────────┤
│  ‹  </>      Markdown · UTF-8 · LF   已保存   字数 · 行数 │  ← 底栏
└──────────────────────────────────────────────────────────┘
```

### 文件管理与保存

- **打开文件**：通过菜单「文件 → 打开…」（`Ctrl/Cmd+O`）、直接把单个 `.md` / `.markdown` 文件拖进窗口，或在文件管理器中双击已关联的 Markdown 文件打开。支持中文与带空格的路径。
- **自动保存**：已保存到磁盘的文档停止输入约 0.8 秒后会自动保存；新建立的未命名文档不会反复弹保存框，而是先写入恢复草稿。
- **异常恢复**：如果程序异常退出或写入失败，恢复草稿会被保留。下次启动时如检测到未清理的恢复草稿，可选择「恢复最新草稿」「丢弃这些草稿」或「暂不处理」。
- **外部修改冲突**：如果文件被其它编辑器同时修改过，TIPO 会暂停自动覆盖并给出提示，你可以选择「重新加载（自动先备份本地修改）」「另存为…」或确认覆盖。
- **编码与换行**：保留原文件的 UTF-8（含 BOM）与 LF/CRLF 换行格式。只读或编码非 UTF-8（如 UTF-16）的文件会明确提示并拒绝覆盖。

### 侧边栏：「文件」与「大纲」双页签

点击侧栏顶部的「文件」或「大纲」即可在两个面板间切换，点击底栏左侧的 `<` 图标（或 `Ctrl/Cmd+Shift+O`）可整体显隐侧栏。

- **「文件」页签（最近打开记录）**：
  - 按最近打开时间倒序排列，最新打开的排在最上面；重复打开同一文件会去重并移到顶部。
  - 当前正在编辑的文件会高亮显示；点击任意记录即可打开对应文件。记录跨会话保存（最多保留 50 条）。
  - 如果某个文件已被移动或删除，点击该记录时 **会自动移除这条失效记录**，并给出轻提示，不会打断当前编辑。
- **「大纲」页签（标题导航）**：
  - 自动提取正文 H1–H6 标题生成树状大纲（代码块里的 `#` 不会被误识别为标题），支持展开 / 折叠。
  - 点击标题跳转到正文对应位置（不会移动你的光标或抢占输入焦点）；滚动正文时大纲自动高亮当前章节。
  - 窗口较窄（小于 900px）时侧栏会自动收起，拉大窗口后恢复。

**调整侧栏宽度**：把鼠标移到侧栏右边缘的分隔线上左右拖拽（范围 160–480px），松手后自动记住宽度；**双击分隔线**可恢复默认 240px。

### 编辑与内容支持

- **基础语法**：标题 H1–H6、段落、粗体、斜体、删除线、引用、分隔线、有序 / 无序列表、任务列表（直接点击复选框勾选，可撤销）、链接、图片、GFM 表格（支持 `Tab` / `Shift+Tab` 在单元格间跳转）、行内代码与围栏代码块。
- **代码块**：自动进行语法高亮（按需加载），右上角带语言标识与「复制」按钮。
- **数学公式**：支持 `$行内公式$` 与 `$$块级公式$$`，由 KaTeX 渲染。双击公式即可在弹窗中修改 LaTeX；语法有误时只局部显示错误提示并保留源码，不影响其它内容编辑。
- **Mermaid 流程图**：使用 ```` ```mermaid ```` 代码块绘制图表；预览与源码同时可见（可折叠源码），语法错误仅局部提示。图表开启严格安全模式，不执行内嵌脚本。
- **图片**：直接粘贴剪贴板图片时，会自动保存到当前文档目录下的 `assets/` 子目录（不会覆盖同名文件）并插入相对路径；未命名文档会先引导你选择保存位置。
- **远程图片与链接**：网络上的图片默认只显示占位卡片，点击「加载远程图片」后才会联网下载。外部链接需按 `Ctrl/Cmd + 点击`（或聚焦后按 Enter）在系统默认浏览器中打开。

### 查找与替换

- 按 `Ctrl/Cmd+F` 打开查找，按 `Ctrl+H`（macOS 为 `Cmd+Option+F`）打开替换。
- 查找条是悬浮在编辑器右上角的**玻璃胶囊**，不遮挡左侧正文布局。支持实时显示 `当前 / 总数` 匹配数、区分大小写（`Aa`）切换、回车跳下一处、`Shift+Enter` 跳上一处。
- 支持「替换」当前匹配与「全部替换」。**全部替换是可一次撤销的操作**：关闭查找栏后在正文中按 `Ctrl/Cmd+Z` 即可一次性恢复全部替换。
- 按 `Esc` 关闭查找栏并回到编辑器继续输入。

### 主题、源码模式与玻璃效果

- **明暗主题**：默认跟随系统外观。点击「视图 → 切换明暗主题」（或在无原生菜单的环境点击右上角月亮 / 太阳图标）可在浅色与深色间切换，选择会自动记忆。
- **配色风格**：参照 Typora 的清爽配色（浅色白底深灰字、浅色侧栏；深色近黑底浅灰字），正文 16px，行高 1.6，长时间阅读舒适。
- **源码模式**：点击底栏左侧的 `</>` 图标或按 `Ctrl/Cmd+/` 切换。源码模式带行号与 Markdown 语法高亮（深浅色均适配），切换到其它文件或返回可视化前会保护原文完整性。
- **液态玻璃 / 毛玻璃效果**：弹窗打开时背景会呈现毛玻璃虚化，弹窗本身、轻提示 Toast、悬浮查找条等浮层带有半透明折射模糊与高光描边。在系统开启「降低透明度」时会自动退回纯色背景以保证可读性。
- **分辨率自适应**：支持 1920×1080（1080p）与 2560×1440（2K）显示器，以及 125% / 150% 等系统缩放比例。启动窗口会按当前屏幕大小自动取合适尺寸并居中（约占屏幕 68% 宽、80% 高），也可自由拖动边缘缩放或最大化。

---

## 快捷键一览

| 操作 | macOS | Windows / Linux |
|---|---|---|
| 新建文件 | `Cmd+N` | `Ctrl+N` |
| 打开文件 | `Cmd+O` | `Ctrl+O` |
| 保存 | `Cmd+S` | `Ctrl+S` |
| 另存为 | `Cmd+Shift+S` | `Ctrl+Shift+S` |
| 撤销 / 重做 | `Cmd+Z` / `Cmd+Shift+Z` | `Ctrl+Z` / `Ctrl+Y`（也兼容 `Ctrl+Shift+Z`） |
| 粗体 / 斜体 | `Cmd+B` / `Cmd+I` | `Ctrl+B` / `Ctrl+I` |
| 查找 | `Cmd+F` | `Ctrl+F` |
| 查找并替换 | `Cmd+Option+F` | `Ctrl+H` |
| 切换源码模式 | `Cmd+/` | `Ctrl+/` |
| 显示 / 隐藏大纲 | `Cmd+Shift+O` | `Ctrl+Shift+O` |
| 关闭窗口 | — | 菜单「文件 → 关闭窗口」 |

> 中文输入法组合输入期间不会拦截编辑与应用快捷键。

---

## 数据安全与原文保护

- **未修改就不写盘**：只是打开文件浏览而没有做任何编辑时，保存、关闭或自动保存都不会改动磁盘上的原文件。
- **未触碰的内容保持原样**：局部编辑时，未改动的段落保留原本写法和格式（例如 Setext 标题写法、`*` 号列表、参考式链接等），不会被整体重排。
- **保守的结构保护**：如果个别复杂嵌套写法（例如 `[**粗体链接**](url)`）在富文本规范化时会改变结构顺序，TIPO 默认先以源码模式打开保护原文，并显示提示横幅，你可以在知情后手动点击「仍尝试可视化编辑」。
- **原子写入**：保存时先写入同目录临时文件并刷新落盘，再原子替换目标文件，避免写到一半断电或崩溃导致文件半截损坏。
- **资源与隐私保护**：本地图片只能加载当前文档所在目录内的图片文件；原始 HTML 标签不会被执行，只会作为文本安全显示；链接仅允许 `http/https`、`mailto` 和相对路径。

### 使用注意事项

1. **跨模式撤销历史不互通**：源码模式与可视化模式的撤销栈相互独立，跨模式切换后不能跨模式撤销上一次切换前的修改（界面切换时也会有提示）；同一模式内的撤销 / 重做完全正常。
2. **原始 HTML 的显示**：文档中的原始 HTML 标签在可视化模式下按纯文本显示（不会渲染成网页样式），需要直接编写 HTML 时可切换到源码模式。
3. **混合换行文件**：如果原文件混用了 LF 和 CRLF，未编辑时保持原样；编辑并保存后统一为文件中占多数的换行格式，并在底栏明确提示。

---

## 从源码运行与构建

### 环境准备

- **Node.js**：`>= 22.12`（推荐 24），使用 `npm ci` 按 `package-lock.json` 安装锁定依赖。
- **Rust**：stable `>= 1.92`，通过 [rustup](https://rustup.rs) 安装（安装后确认 `cargo`、`rustc` 已加入 PATH）。
- **各平台构建依赖**：

| 平台 | 依赖 |
|---|---|
| macOS | Xcode Command Line Tools：`xcode-select --install`（自带 WKWebView） |
| Windows | Visual Studio Build Tools（勾选「使用 C++ 的桌面开发」）+ 系统 WebView2 Runtime（Windows 10/11 通常已内置） |
| Ubuntu 24.04 | `sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf` |

> 国内网络拉取 crates 较慢时，仓库 `.cargo/config.toml` 已默认配置了 `rsproxy.cn` 稀疏镜像（Cargo 仍会按 SHA-256 校验包完整性）。在海外或 CI 环境如需直连官方 crates.io，临时移走该文件即可。

### 运行与本地打包

```bash
# 1. 安装前端依赖
npm ci

# 2. 启动桌面开发模式（自动启动 Vite 并打开 Tauri 桌面窗口）
npm run tauri dev

# 3. 构建当前平台的 Release 安装包
npm run tauri build
```

本地构建产物输出在 `src-tauri/target/release/bundle/` 下：
- Windows：`bundle/nsis/` 下的 `*-setup.exe`
- macOS：`bundle/dmg/*.dmg` 与 `bundle/macos/TIPO.app`
- Linux：`bundle/deb/*.deb`

> macOS 和 Linux 的安装包需要在对应系统的机器（或对应平台的 CI runner）上构建，Windows 无法直接交叉编译出 macOS `.dmg` 或 Linux `.deb`。

### 常用检查与测试命令

```bash
npm run typecheck        # TypeScript 严格类型检查
npm test                 # 前端与文档核心逻辑单元测试（Vitest）
npm run test:rust        # Rust 文件读写、安全替换、恢复草稿与路径防护测试
npm run test:e2e         # Playwright 浏览器端到端测试（需先执行 npx playwright install）
npm run build            # TypeScript 检查 + Vite 前端生产构建
npm run verify:chunks    # 验证 CodeMirror / KaTeX / Mermaid 等保持按需懒加载
```

### 云端三平台自动打包（GitHub Actions）

仓库内提供了两条打包工作流，提交到 GitHub 后可云端编译并发布到 Releases，无需本地配置多平台环境：

- **`.github/workflows/release-tipo-all.yml`**：在 `windows-latest`、`ubuntu-24.04`、`macos-latest` 三台原生 runner 上分别构建 Windows NSIS 安装包、Ubuntu 24.04 `.deb` 和 macOS `.dmg` / `.app.zip`，汇总发布到同一个 Release。
  - 推送形如 `v0.1.0-tipo.*` 的标签（如 `git push origin v0.1.0-tipo.5.4`）会自动触发，也可在 GitHub Actions 页面手动运行。
- **`.github/workflows/release-macos-universal.yml`**：在 Intel `macos-13` runner 上构建 **Universal 2 通用包**（同时含 ARM64 与 x86_64，Intel Mac 和 Apple Silicon 都能原生运行），推送形如 `v0.1.0-macos.*` 的标签触发。

---

## 代码目录结构

```text
src/                        # 前端代码（原生 TypeScript + DOM/CSS）
  main.ts                   # 应用入口
  app/                      # 总控制器、布局、主题、原生桥接与窗口标题
    controller.ts           # 协调文档会话、编辑器、大纲、最近记录、查找、冲突与恢复
    layout.ts               # 界面 DOM 骨架与横幅构造
    bridge.ts               # 前端与桌面端之间的接口定义
    theme.ts                # 主题偏好保存与系统主题跟随
  components/               # 少量原生 UI 组件：菜单栏（menuBar.ts）、查找栏、模态弹窗
  document/                 # 文档会话、保存协调、最近打开记录、格式与链接安全检查
  editor/                   # Milkdown 编辑器封装、数学公式、代码块与图片节点、查找插件
  source/                   # CodeMirror 6 源码编辑器（按需动态加载）
  outline/                  # 大纲提取、树状态与大纲面板
  styles/                   # 主题令牌、布局与液态玻璃样式、正文排版样式
src-tauri/                  # Rust 桌面端与系统集成
  src/
    lib.rs                  # Tauri 启动配置、命令注册、自适应窗口与事件处理
    file_ops.rs             # 编码识别、SHA-256 指纹与原子安全写入
    recovery.rs             # 恢复草稿读写与管理
    assets.rs               # 粘贴图片保存与防重名
    protocol.rs             # 本地图片安全加载协议
    menu.rs                 # 各平台原生菜单与菜单动作映射
  tauri.conf.json           # 产品名、窗口、权限与打包配置
tests/                      # 单元测试、语料测试与 Playwright 端到端测试
.github/workflows/          # 云端打包发布工作流
```

## 许可证

本项目基于开源许可证发布，详见根目录 [LICENSE](LICENSE) 文件。
