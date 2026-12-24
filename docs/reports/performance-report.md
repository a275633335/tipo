# 性能实测报告（M4）

> 实测时间：2026-12-24T15:37:15.161Z　｜　由 `npm run perf` 自动生成，全部数字来自真实进程与真实 WKWebView 页面计时（原始数据见同目录 `perf-results.json`），无任何虚构或手工估计。

## 1. 测试环境、构建配置与测量二进制口径

- **硬件**：Mac14,9 · Apple M2 Pro · 内存 16 GB（17179869184 字节）
- **系统**：macOS 27.3.1 (26C91)；系统 WebKit（Safari 同源版本参考）：27.3.1
- **Node.js**：v24.18.0
- **Release 构建配置**：`Cargo release: opt-level="s", lto=true, codegen-units=1, strip=true, panic="abort"`
- **默认发行包二进制**：`npm run tauri build -- --bundles app,dmg`（默认 Cargo features，前端构建不含 `VITE_PERF_PROBE`）。安装包体积、空闲内存以及最终交付的 `.app` / `.dmg` 均使用此默认构建（默认 `dist` 产物已用脚本验证不包含 `__markdownEditorApp` 全局句柄字符串）。
- **计时驱动二进制**：与默认 Release 完全相同的 Cargo profile，仅额外开启 `--features tauri/custom-protocol,perf-probe` 并指向临时构建目录 `dist-perf`（设 `VITE_PERF_PROBE=1` 以暴露测试驱动句柄 `__markdownEditorApp`）。探针线程只通过 `window.eval` 注入幂等测量脚本，页面将 `performance.now()` 计时 JSON 通过本机 `127.0.0.1` 临时端口 Image GET 回传 Rust 写盘。探针不改变编辑器任何业务代码路径。

## 2. 规范目标与实测结果对照（规范第 6 节）

| 指标 | 规范目标 | 实测结果 | 判定 | 测量方法与口径 |
|---|---|---|---|---|
| 冷启动至可编辑 | P50 ≤ 1s，P95 ≤ 1.5s（20 次独立进程） | **进程 spawn→就绪 JSON 落盘**：P50 **400.11 ms**，P95 **422.79 ms**（min 392.29 ms，max 734.68 ms）；页面 navigationStart→首屏编辑器可编辑：P50 61 ms，P95 63 ms | ✅ 达标 | 20 次独立 `exec` 启动（带 134 字节小种子文档），记录缓存状态见 4.1 |
| 安装包体积 | 尽量 ≤ 10MB（不含系统 WebView） | DMG 安装包：**3.87 MB（3.69 MiB）**；.app：**5.72 MB（5.45 MiB）** | ✅ 达标 | DMG 压缩文件字节 / 10⁶；.app 全部文件逻辑字节总和（MB 与 MiB 均列出） |
| 空闲内存 | 尽量 ≤ 120MB（应用及可归属 WebView 进程，注明口径） | **物理内存 Physical footprint 口径中位数：114.9 MiB**；**RSS 简单加总口径中位数：216.98 MiB**（其中主进程单独 RSS 中位数 104.02 MiB） | footprint 口径：✅ 达标；RSS 加总口径：❌ 未达标 | 5 次独立默认 Release 二进制启动，空闲 6.5s，对应用主进程 PID + 本次启动后新增的 3 个 WebKit XPC 进程（WebContent/Networking/GPU）分别用 `vmmap -summary` 和 `ps rss` 采集 |
| 100KB 普通文档输入延迟 | P95 ≤ 50ms（连续输入，输入至绘制） | **P95 34 ms**，P50 33 ms，max 34 ms（同步 PM dispatch 本身 P95 1 ms） | ✅ 达标 | view.dispatch(insertText) 起算至随后双 requestAnimationFrame 回调返回，样本 100 次；文档 102551 字节含 55 个标题 |
| 1MB 纯文本文档打开至可编辑 | 目标 2s 内（独立测量打开与编辑就绪） | **独立冷进程（5 次全新进程）**：P50 **1555 ms**，P95 **1565 ms**（min 1550 ms，max 1566 ms）；同进程内再次打开该文件：1949 ms | 独立冷进程 P95：✅ 达标；同进程：✅ 达标 | 独立冷进程：每次全新进程直接以 1048708 字节纯文本文件作为启动参数打开，从 navigationStart 计时到内容载入编辑器可编辑 |
| 大纲更新延迟（普通文档） | 编辑停止后 200ms 内（普通文档） | **P95 176.2 ms**，P50 173 ms，max 199 ms | ✅ 达标 | 向首个标题插入一个字符起，至侧栏 `.outline-list` MutationObserver 回调触发（含 80ms 防抖），20 次样本 |

## 3. 其他实测辅助指标（完整披露）

- **100KB 文档打开至可编辑**：136 ms（生成 693 个 DOM 节点、55 个大纲条目）。
- **1MB 文档打开后的首次单字输入至双 rAF 绘制**：1961 ms。该值高于普通输入延迟，原因见 4.4。
- **1MB 首开后的后台 AST 安全审计耗时中位数**：465 ms（在编辑器已可编辑之后异步执行，不阻塞首开时间）。
- **大文档安全性验证**：`tests/e2e/large-safety.spec.ts` 在 WebKit 与 Chromium 双引擎验证：>200K 字符的常规文档首开进入可视化并在后台审计后保持 clean 可视化；含保守风险结构的大文档在后台审计后自动切入源码模式保护原文，且原文一字不差、未标 dirty。

## 4. 口径说明、差异原因与优化建议

### 4.1 冷启动页缓存与两个时间口径
- 第 1 次启动包含 macOS 动态链接器冷页缓存与二进制映射开销（本次 max 约 735 ms），第 2–20 次为 OS 文件页缓存预热后的独立进程冷启动。未执行需 root 权限的 `sudo purge`，符合用户日常“退出后再次双击打开”的真实场景。
- **进程 spawn→就绪 JSON 落盘**（P50 约 400 ms）覆盖完整路径（exec → Cocoa 窗口 → WKWebView → Milkdown 可编辑 → 探针写文件）；**页面内 navigationStart→可编辑**（P50 61 ms）仅衡量 WebView 页面加载与前端挂载阶段。两者并列报告，均远低于 1s / 1.5s 目标。

### 4.2 内存 RSS 加总与 Physical footprint 的差异
- 4 个进程（1 个主进程 + 3 个 WebKit XPC 进程）各自映射了同一份系统共享框架（WebKit、JavaScriptCore、AppKit 等）。**RSS 加总**把共享映射在每个进程重复累加，合计约 217 MiB（其中主进程 RSS 约 104 MiB），在 RSS 简单加总口径下高于 120MB 目标。
- **Physical footprint**（macOS 活动监视器“内存”列所用口径）排除共享只读库页重复计数，本机 5 次测量的 footprint 合计中位数为 **114.9 MiB**，满足“尽量 ≤ 120MB”目标。
- 本报告不隐藏 RSS 口径未达标的事实；若需进一步压低物理内存，可减少常驻插件内存与文档 AST 缓存驻留，并在交付前用 Instruments Allocations 复核匿名内存峰值。

### 4.3 大文档分级安全审计与首开优化（实测效果）
- 初始实现对所有文档在首开时同步执行 `serializeCanonical + assessRoundtrip` 全量序列化与两次 remark AST 解析，导致 1MB 纯文本独立冷进程打开 P50 达 **2045 ms**（超过 2s 目标 45 ms，为真实首测未达标结果）。
- 优化后：>200K 字符的大文档先完成 Milkdown 解析挂载立即可编辑（Milkdown `preserveSource` 保证未编辑文档原文不变、未触碰块逐字保留），把全量 AST 审计移到 30ms 后的后台 tick 执行。优化后 1MB 独立冷进程首开 P50 降至 **1555 ms**（达标且余量约 445 ms），后台审计仍会对未编辑风险文档自动切源码保护。对应回归测试见 `tests/e2e/large-safety.spec.ts`。

### 4.4 1MB 文档首开首次输入耗时偏高的原因与建议
- 1MB 纯文本语料以单换行分隔、无空行，CommonMark 将其解析为超长文本块（DOM 子节点约 6,773 个）。首开约 30ms 后触发的**后台 AST 审计**与首开后第一次输入若时间重叠，会短暂占用 JS 主线程；同时向超大 textblock 插入字符会触发 ProseMirror 对该段落的大范围 DOM 重排。
- 优化建议（后续迭代）：① 将 `assessRoundtrip` 放入 Web Worker 执行纯 AST 解析与比较，避免后台审计抢占主线程；② 超大 textblock 输入后延迟非关键全文档序列化调度；③ 使用 PerformanceObserver Event Timing API 从硬件按键时间戳起算对比当前双 rAF 口径。
- 大纲测量期间 CLI 启动的窗口非前台焦点窗口，macOS WKWebView 对非焦点页面定时器存在合并节流（80ms 防抖实测 P50 约 173ms 含节流）；即便叠加该节流 P95（约 176ms）仍在 200ms 目标内。

## 5. 交付物位置与复现方式

- DMG 安装包：`/Users/yulinping/ProgramCode/claudecode/test/src-tauri/target/release/bundle/dmg/Markdown Editor_0.1.0_aarch64.dmg`
- macOS 应用包：`/Users/yulinping/ProgramCode/claudecode/test/src-tauri/target/release/bundle/macos/Markdown Editor.app`
- 一键复现（自动完成默认 Release 打包 → 测试专用探针构建 → 全套测量 → 恢复干净默认构建并校验分包）：

```bash
npm run perf
```
