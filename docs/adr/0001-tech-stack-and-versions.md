# ADR 0001：技术栈、包选型与锁定版本原则

状态：已采纳（2026-12-24；M0 实测后修订）

## 调研事实（均通过 registry / crates.io 实际查询验证）

1. npm 上 `@milkdown/plugin-commonmark` **不存在（404）**；Milkdown 7 的 CommonMark 预设包名为 `@milkdown/preset-commonmark`，GFM 为 `@milkdown/preset-gfm`。
2. 当前 npm `latest` 的 Tauri Rust crate 为 `3.0.0-alpha.7`（预发布），不符合规范的 Tauri 2 要求；crates.io 上最新 Tauri 2 稳定版为 `2.13.1`（MSRV Rust 1.92），对应 `tauri-build 2.8.1`、`@tauri-apps/cli 2.13.1`、`@tauri-apps/api 2.13.0`。
3. `@milkdown/plugin-math` 最新发布停留在 `7.5.9`，依赖中写死 `@milkdown/utils@7.5.9`、`@milkdown/exception@7.5.9`，而核心包已演进到 `7.27.0`。强行混用会引入两套 utils/ctx 实现。
4. Milkdown 官方 `@milkdown/components` 的 code-block 组件基于 CodeMirror 6；若静态引入，会让 CodeMirror 6 进入首屏主包，违反“源码模式 CodeMirror 6 延迟加载”和启动速度目标。
5. `@milkdown/preset-commonmark@7.27.0` 内置 `micromark-extension-cjk-friendly` 与 `remark-inline-links`；`@milkdown/preset-gfm@7.27.0` 内置 `prosemirror-safari-ime-span`（WebKit 输入法兼容）并支持 footnote。
6. **Milkdown 7.27 新特性（源码级核实 `lib/index.js`）**：
   - `preserveSourceCtx`（默认 false）开启后内置块级源码保留序列化器：未触碰的顶层块原样保留原始字符串，仅重写变更块，并在写出前通过 `parser` 重解析验证等价性，验证失败回退整篇标准序列化；未编辑文档直接返回原文。因此本应用**显式开启 `preserveSourceCtx = true`**。
   - `Editor.enableView(false)` 是官方无头模式开关（内部挂载 `noEditorView`）；`getMarkdown()` 在无 view 时自动回退 `editorStateCtx`，可在纯 Node/Vitest 中无头测试往返序列化。
   - `$remark`、`$nodeSchema` 返回数组元组，传给 `Editor.use` 前需 `.flat(Infinity)` 展平；自定义 slice 需由 Milkdown 插件工厂通过 `ctx.inject` 注入（不能仅 `ctx.set`），且必须在读取它的 `$view` 工厂之前注册。
   - Vite 8.4.6 默认使用 **Rolldown 1.6**（非 Rollup/esbuild），构建配置按 Rolldown 语义编写（不设置 `minify: 'esbuild'`，依赖动态 `import()` 自动分包）。
   - `tauri-build 2.8.1` 的 `fileAssociations` 支持字段实测为 `ext/name/description/role/mimeType/...`（不含 `uti`/`conformingTo`），已按报错给出的合法字段修正。
7. **代码高亮与撤销栈（源码级核实）**：`@milkdown/plugin-prism` 是 `$prose` 插件，只能在 `EditorState.create` 时挂载；若在运行后通过 ProseMirror `state.reconfigure` 追加插件会重建 `state.plugins` 导致 **ProseMirror 撤销历史丢失**。同时其 `refractor` 高亮引擎本身独立于插件壳存在（含 62 种常用语言）。

## 决策

- **Tauri 2 锁定稳定线**：Cargo `tauri = "2.13.1"`、`tauri-build = "2.8.1"`、`tauri-plugin-dialog = "2.9.0"`、`tauri-plugin-opener = "2.7.3"`；JS 侧对应精确版本，`Cargo.lock`、`package-lock.json` 均提交。
- **Milkdown 锁定 `7.27.0` 单一版本族**：显式安装 core、ctx、prose、utils、transformer、preset-commonmark、preset-gfm、plugin-history、plugin-listener、plugin-clipboard、plugin-indent、plugin-frontmatter，全部精确 `7.27.0`。使用原生 `Editor.make()` 集成，不引入 Crepe/React/Vue。开启 `preserveSourceCtx = true` + `remarkStringifyOptions` 规范化。
- **代码高亮（修订）**：不引入 `@milkdown/plugin-prism` 包壳，直接锁定使用其内部同款 `refractor@5.0.0`（Milkdown 插件底层的 Prism 语法引擎），放进常驻 ProseMirror decoration 插件中：
  - 首屏时引擎为 `null`（`DecorationSet.empty`，零开销）；
  - 挂载完成后动态 `import('refractor')`，加载完成后用一条仅带 meta 的 transaction（`tr.setMeta(highlightKey, true)`，**不改 doc、不动 history**）触发装饰计算；
  - 后续每次编辑通过 `findDiffStart` 只重算变更所在的 `code_block` 装饰，非代码块编辑仅 `old.map`。
  理由：保证 CodeMirror 与高亮引擎都不阻塞首屏，且绝不通过 `state.reconfigure` 破坏撤销历史。
- **数学公式（偏离官方旧插件的受控替代）**：不用停留在 `7.5.9` 的 `@milkdown/plugin-math`，改用 Milkdown 公开 `$nodeSchema` / `$view` API + `remark-math@6.0.0` + 按需 `import('katex')`（锁定 `katex@0.19.1`）实现 `math_inline` / `math_block`。
  - `npm audit` 曾报告 `micromark-extension-math` 传递依赖 `katex@0.16.47`（GHSA-238p-pmpm-9mq7，3 个 low）。已通过 `package.json` 的 `"overrides": { "katex": "0.19.1" }` 将整个依赖树统一到 `0.19.1`（已验证单一版本 dedupe，`npm audit` 为 **0 vulnerabilities**，往返测试全绿），不采用 npm 建议的 `remark-math@3.0.1` 破坏性降级。
  - 渲染参数：`throwOnError: true`（捕获后局部显示错误与源码）、`strict: 'ignore'`、`trust: false`、`output: 'html'`。源码始终在节点 `attrs.value` 中。
- **Mermaid**：锁定 `mermaid@13.0.0`，动态 `import('mermaid')` 按需加载，`securityLevel: 'strict'`、`startOnLoad: false`、`suppressErrorRendering: true`，屏外 scratch 容器测量后清理，错误局部展示不阻断编辑，源码始终在 `code_block` 节点中。
- **CodeMirror 6 仅限源码模式**：`codemirror@6.0.2` / `@codemirror/lang-markdown@6.5.3` 仅由 `src/source/` 引用，并由应用层动态 `import()` 加载。
- **TypeScript `5.9.3` + Vite `8.4.6` + Vitest `5.1.2`**：TS 7 原生编译器线不冒进，经 `tsc --noEmit` 验证 5.9.3 对 Milkdown 泛型类型完全兼容。
- **Rust 与 crates 下载加速（本机实测后配置）**：
  - 本机直连 `static.rust-lang.org` 实测约 25–75KB/s（16 分钟未完成工具链下载），切换 USTC 镜像 `RUSTUP_DIST_SERVER=https://mirrors.ustc.edu.cn/rust-static` 后实测 ~2.7MB/s，1 分钟内完成安装；`rustup` 由 Homebrew `brew install rustup` 提供（路径 `/opt/homebrew/opt/rustup/bin`）。
  - 项目 `.cargo/config.toml` 配置 `rsproxy-sparse`（`sparse+https://rsproxy.cn/index/`）替代直连 crates.io（实测仅 ~75KB/s）。Cargo 仍按索引 SHA-256 校验包内容；海外构建者可删除该文件恢复官方源。README 记录该说明。
