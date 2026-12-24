# ADR 0001：技术栈、包选型与锁定版本原则

状态：已采纳（2026-12-24）

## 背景

规范指定 Tauri 2 + Rust、TypeScript + Vite + 原生 DOM/CSS、Milkdown（ProseMirror）、CodeMirror 6 延迟加载、KaTeX/Mermaid/代码高亮按需加载。规范要求“锁定经过验证的依赖版本并提交 lockfile；不得凭空指定版本”。

## 调研事实（均通过 registry / crates.io 实际查询验证）

1. npm 上 `@milkdown/plugin-commonmark` **不存在（404）**；Milkdown 7 的 CommonMark 预设包名为 `@milkdown/preset-commonmark`，GFM 为 `@milkdown/preset-gfm`。
2. 当前 npm `latest` 的 Tauri Rust crate 为 `3.0.0-alpha.7`（预发布），不符合规范的 Tauri 2 要求；crates.io 上最新 Tauri 2 稳定版为 `2.13.1`（MSRV Rust 1.92），对应 `tauri-build 2.8.1`、`@tauri-apps/cli 2.13.1`、`@tauri-apps/api 2.13.0`。
3. `@milkdown/plugin-math` 最新发布停留在 `7.5.9`（2023 年前后版本线），依赖中写死 `@milkdown/utils@7.5.9`、`@milkdown/exception@7.5.9`，而核心包已演进到 `7.27.0`。强行混用会引入两套 utils/ctx 类型与实现。
4. Milkdown 官方 `@milkdown/components` 的 code-block 组件基于 CodeMirror 6；若静态引入，会让 CodeMirror 6 进入首屏主包，违反“源码模式 CodeMirror 6 延迟加载”和启动速度目标。
5. `@milkdown/preset-commonmark@7.27.0` 内置 `micromark-extension-cjk-friendly`（中文标点包裹强调的正确解析）与 `remark-inline-links`；`@milkdown/preset-gfm@7.27.0` 内置 `prosemirror-safari-ime-span`（WebKit 输入法组合 span 兼容插件）——对 macOS WKWebView 中文输入非常关键。

## 决策

- **Tauri 2 锁定稳定线**：Cargo `tauri = "=2.13.1"`、`tauri-build = "2.8.1"`，Rust 插件 `tauri-plugin-dialog = "=2.9.0"`、`tauri-plugin-opener = "=2.7.3"`（版本号与已验证 npm 插件一一对应），lockfile 提交。禁用 `tauri 3.0.0-alpha`。
- **Milkdown 锁定 `7.27.0` 单一版本族**：按包显式安装 `@milkdown/core`、`ctx`、`prose`、`utils`、`transformer`、`preset-commonmark`、`preset-gfm`、`plugin-history`、`plugin-listener`、`plugin-clipboard`、`plugin-indent`、`plugin-frontmatter`、`plugin-prism`，全部精确 `7.27.0`。不引入 Crepe 或任何 React/Vue 封装。
- **代码块高亮**：使用官方 `@milkdown/plugin-prism`（基于 ProseMirror decoration 渲染语法高亮，保留标准围栏 `code_block` 节点与 Markdown 往返），并在编辑器初始化完成后异步挂载（动态 `import()`），避免阻塞首屏。不引入 `@milkdown/components` 的 CM6 code-block，确保 CM6 只出现在 `src/source/` 的异步 chunk 中。
- **数学公式替代实现（偏离“优先复用官方插件”的受控偏离）**：不使用版本漂移的 `@milkdown/plugin-math@7.5.9`，改用 Milkdown 公开 `$nodeSchema` API + `remark-math@6.0.0`（写入 `remarkPluginsCtx`）+ 动态 `import('katex')` 渲染自研 `math_inline` / `math_block` 两个节点。理由：保证 Milkdown 7.27 依赖单一版本族；KaTeX 仅在文档实际含公式时加载；解析失败局部显示源码与错误提示，不阻断编辑。Mermaid 同理：作为 `code_block` 且语言为 `mermaid` 的节点视图增强，按需 `import('mermaid')` 并以 `securityLevel: 'strict'` 渲染，源码始终在文档模型中。
- **CodeMirror 6 仅限源码模式**：`codemirror`、`@codemirror/lang-markdown` 只被 `src/source/` 引用，并由应用层通过 `await import('../source/sourceEditor')` 动态加载。
- **TypeScript 使用 `5.9.3`**：registry 最新为 `7.1.2`（原生 Go 编译器线），为保证 Milkdown 复杂泛型 `.d.ts` 与 Vitest 类型检查稳定，选用经 `tsc --noEmit` 验证的 5.9.3。
- **Vite `8.4.6` + Vitest `5.1.2`**：Vitest peerDependencies 已确认支持 `vite ^8.0.0`，Node 运行时为 v24.18.0（满足 Vite 8 要求）。
- 所有 npm 依赖以 `--save-exact` 写入 `package.json` 并提交 `package-lock.json`；Rust 以 `Cargo.lock` 锁定。

## 后果

- 所有编辑器节点处于同一 Milkdown 7.27.0 上下文，无多版本 ctx 冲突。
- 首屏主包不含 CodeMirror、KaTeX、Mermaid 与 Prism（均按需加载）。
- 数学节点需自研维护约 150–200 行适配代码，但行为完全可控且有往返测试覆盖。
