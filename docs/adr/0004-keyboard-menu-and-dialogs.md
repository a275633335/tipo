# ADR 0004：快捷键、原生菜单、对话框与文件关联实现决策

状态：已采纳（2026-12-24）

## 1. 快捷键与系统菜单单一通道（防双触发）

规范 5.5 明确：“快捷键需避免系统菜单与编辑器重复触发；不得拦截输入法关键组合键”。

- **应用级快捷键**（`Cmd/Ctrl+N/O/S`、`Cmd/Ctrl+Shift+S`、`Cmd+F`、`Cmd+Option+F`（Win/Linux `Ctrl+H`）、`Cmd/Ctrl+/`、`Cmd/Ctrl+Shift+O`）只在 **Rust 原生菜单** `MenuItem::with_id` 中注册 accelerator（`src-tauri/src/menu.rs`）。原生菜单拦截按键后触发 `on_menu_event`，通过 `app.emit("menu-action", action)` 发送到前端单一监听器处理（`tauriBridge.onMenuAction` → `AppController.handleMenuAction`）。
  - 在桌面环境（`bridge.isDesktop === true`）中，前端**不再**注册这些组合键的 `keydown` 监听，从结构上杜绝“原生菜单一次 + DOM keydown 一次”的双触发。
  - 在非桌面浏览器测试台架中（无原生菜单栏），控制器启用等价的 `keydown` 监听并显示内嵌菜单栏回退组件（`src/components/menuBar.ts`），两者都只调用同一组 `handleMenuAction` 业务逻辑且不注册额外全局快捷键；桌面环境隐藏该内嵌菜单栏，继续由原生菜单栏单一呈现。
- **编辑器内快捷键**（`Cmd/Ctrl+Z` 撤销、`Cmd/Ctrl+Shift+Z`（Win/Linux 兼容 `Ctrl+Y`）重做、`Cmd/Ctrl+B` 粗体、`Cmd/Ctrl+I` 斜体、Tab/Shift+Tab 表格导航）：
  - 原生“编辑”菜单的撤销/重做/粗体/斜体项**不绑定 accelerator**（点击菜单仍通过 `menu-action` 调用编辑器命令），因此按键直接由 ProseMirror keymap 接收处理，不会和 WebView 原生 `undo:` responder 或浏览器历史栈冲突。
  - Cut / Copy / Paste / Select All 使用系统 `PredefinedMenuItem`（原生 responder 与 WebView 剪贴板事件正常工作，无自定义命令竞争）。
- **输入法保护**：所有自研键盘处理函数首行判断 `if (event.isComposing || event.keyCode === 229) return;`；ProseMirror keymap 自身同样跳过组合期间按键（M0 WebKit 实测验证 `isComposing=true`/`keyCode=229` 的 `Meta+B` 不触发加粗）。`setMarkdown` 使用默认 `deferWhileComposing: true`。

## 2. 不使用 `window.confirm` / `window.prompt` / `window.alert`

WKWebView 在 Tauri 嵌入环境下对 JavaScript 原生模态弹窗支持不可靠（静默无响应或阻塞运行循环），且样式与明暗主题不一致。

- 所有确认与文本输入使用自研无障碍原生 DOM 模态组件（`src/components/modal.ts`）：
  - `role="dialog"`、`aria-modal="true"`、`aria-labelledby`；
  - 焦点圈定（Tab 循环）、Escape 返回指定取消值（在 `document` capture 阶段拦截，绝不漏给编辑器）、关闭后恢复触发前焦点；
  - 按钮文案明确动作（“保存”/“不保存”/“取消”，“确认覆盖”带 danger 标识），支持 Promise 等待结果。
- 文件选择与保存路径使用官方 `@tauri-apps/plugin-dialog`（系统原生打开/保存面板），对应 Rust 插件 `tauri-plugin-dialog` 版本严格匹配（`2.9.0`），capability 只开放 `open/save/confirm/message` 四项权限。

## 3. 单窗口单文档与外部打开

- 单实例窗口（`label: "main"`），不创建多标签页或多窗口。
- 文件来源统一汇入“带未保存确认的打开流程” `AppController.openFilePath`：
  - 启动命令行参数（Windows/Linux 双击文件关联，或终端带路径启动）在 Rust 初始化时收集进 `pending_open` 队列；
  - macOS 系统文件关联打开（`RunEvent::Opened { urls }`，含 `file://` URL 转本地路径）在运行期间推入同一队列并发送信号事件 `"open-files-pending"`；
  - 前端启动后及收到信号时统一调用 `cmd_drain_pending_open_files` **原子排空队列**，避免“事件先于监听器到达导致冷启动丢路径”或“事件与缓冲区重复打开同一文件”；
  - 拖入文件走 Tauri 原生窗口 `onDragDropEvent`（`payload.type === 'drop'` 时拿到真实磁盘路径列表；单次多文件只打开第一个并提示单窗口限制，非 `.md`/`.markdown` 明确拒绝且不替换当前文档）。

## 4. 关闭与退出保护

- Rust 在 `setup` 中对主窗口注册 `WindowEvent::CloseRequested` 拦截，并在 `app.run` 中拦截 `RunEvent::ExitRequested`（macOS Cmd+Q / 原生 Quit 菜单会走 ExitRequested，不拦截就会绕过保存确认直接终止）。
- 拦截时发送 `app-close-requested` 事件给前端；前端 `handleCloseRequest`：
  1. 同步编辑器当前文本到会话；
  2. 有未保存内容则弹模态（保存 / 不保存 / 取消）；选择保存失败或冲突未解决时**中止关闭**；
  3. 无未保存内容时 `await saveCoordinator.saveNow()` 排空在飞写入，若仍 dirty（写入失败）则中止关闭；
  4. 确认可关闭后调用 `cmd_confirm_close`（设置 `allow_close = true` 并关闭窗口，后续 `ExitRequested` 正常放行）。

## 5. 为什么不使用 `fs` 插件或宽泛 assetProtocol

自定义 Rust 命令拥有完整测试覆盖且 capability 里**不包含**通用文件读写权限，WebView 无法绕过 `write_markdown_file` 直接写任意路径文件。本地图片走自研 `local-img` 协议，仅允许当前文档所在目录 canonical 路径之内的白名单图片扩展名（拒绝 `../`、符号链接逃逸与非图片文件）。
