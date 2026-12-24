# ADR 0002：文档会话、无损打开与原子安全保存

状态：已采纳（2026-12-24；M0 实测后修订）

## 决策

### 1. 字节与编码层（Rust 独占磁盘读写）

- 前端不调用通用 `fs` 插件；所有文件读写通过自定义 Rust 命令 `cmd_read_markdown_file`、`cmd_write_markdown_file`、`cmd_check_file_fingerprint` 完成，参数有长度与 NUL 字节上限校验。
- `read_markdown_file` 读取原始字节：
  - `FF FE` 或 `FE FF` 开头直接返回 `UnsupportedEncoding`（不打开乱码）；
  - 严格 `String::from_utf8` 解码，失败返回 `UnsupportedEncoding`；`EF BB BF` BOM 记录 `bom: true` 并在传给编辑器前剥离；
  - EOL 检测：扫描 `\r\n` 与孤立 `\n`/`\r`。全 LF → `lf`；全 CRLF → `crlf`；混杂 → `mixed`，`preferredEol` 取多数派（平局 LF）。
  - 磁盘指纹 `FileFingerprint { size, mtimeMs, sha256 }`（SHA-256 内容哈希为准，mtime 辅助）。
- 换行策略：
  - 会话与编辑器内部统一使用 `\n`。
  - 写盘编码在 Rust 内完成：目标 EOL 为 `crlf` 时把 `\n` 替换为 `\r\n`，按 `bom` 前置 UTF-8 BOM。
  - **混合换行明确策略**：文件从未编辑时永不写盘、原字节不变；一旦编辑保存，统一转换为 `preferredEol`（状态栏显示 `混合换行 → 统一为 LF/CRLF` 明示策略）。
- **末尾换行约定保留**：`DocumentSession.endsWithNewline` 记录原文是否以换行结束；编辑保存时 `textForDisk` 在写盘字符串上补齐末尾换行（内存比较基准不追加，不会导致永远 dirty），避免产生 `\ No newline at end of file` diff 噪声。

### 2. 原子写入与冲突防护（`src-tauri/src/file_ops.rs`）

`write_markdown_file(path, text, bom, eol, preferredEol, expected, force)`：
1. 已存在文件先做只读检查（Unix `mode & 0o222 == 0` 或只读标志）→ 直接返回 `PermissionDenied`，即便 `force: true` 也不绕过只读检查。
2. 乐观并发：`expected` 为 `Some(fp)` 且非 `force` 时，读取当前磁盘指纹比对 SHA-256；不一致返回 `Conflict { current: Some(cur) }`（若文件被外部删除返回 `Conflict { current: None }`），绝不写入。`expected: None` 明确表示调用方不要求版本比对（用于另存为到对话框已确认的目标）；Save As 由前端传 `force: true`。
3. 已存在文件若是指向别处的符号链接，通过 `fs::canonicalize` 解析真实目标替换，**不破坏符号链接本身**。
4. 在真实目标**同目录**用 `create_new(true)` 创建唯一临时文件 `.<stem>.<pid>.<counter>.tmp`，RAII `TempGuard` 保证任何错误或提前返回时自动删除临时文件：
   - `write_all` → `sync_all` → 关闭句柄（Windows 兼容）→ 复制原文件权限；
   - Unix：`fs::rename(tmp, target)` 原子替换并尽力 `fsync` 父目录；
   - Windows（修订）：`MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)`（同目录同卷原子替换，兼容目标已存在场景），失败时临时文件被清理，原文件不动。

### 3. 文档会话与保存协调器

- `DocumentSession`（`src/document/session.ts`）：字段含 `path`、`originalText`、`lastSavedText`、`currentText`、`bom`、`eol`、`preferredEol`、`fingerprint`、`mode`、`readonly`、`conflicted`、`revision`、`savedRevision`、`draftId`。
  - `isDirty = currentText !== lastSavedText`（内容驱动，天然处理“改回原文不 dirty”与“保存期间新编辑仍 dirty”）。
  - 未编辑文件 `currentText === lastSavedText`，`saveNow` 与自动保存定时器直接跳过 I/O。
- `SaveCoordinator`（`src/document/saveCoordinator.ts`）：
  - 依赖注入 `SaveIO`（生产为 Tauri invoke 实现，测试为可控 Promise 实现），核心逻辑无 DOM 依赖。
  - 串行排空循环：任意时刻最多一个 `io.writeFile` 在飞；写入期间新增的保存请求合并为一个最新快照任务排在循环后段；所有 `saveNow` Promise 在排空完成且会话 clean 时 resolve `true`，冲突或错误时 resolve `false`。
  - 写盘成功后使用快照的 `{ text, revision }` 调 `markSaved`——若期间有新输入，`isDirty` 仍为 `true`，自动安排下一轮自动保存，绝不误报“已保存”。
  - 自动保存：800ms 防抖，仅对 `path != null && isDirty && !conflicted` 生效；未命名文档到期仅写恢复草稿；冲突或写入失败时仅更新恢复草稿/停止自动重试（避免失败后无退避死循环，新编辑再重新武装）。
- 恢复草稿：`recovery.rs` 存于 `app_data_dir()/recovery/<id>.json`（同目录临时文件 + fsync + rename 原子写入）；`id` 严格白名单字符（字母数字 `-` `_`，≤80 字符）防路径穿越；列表按 `updatedAtMs` 倒序并跳过单个损坏 JSON，不阻塞其它草稿恢复；删除幂等。

### 4. 双层往返保护（源码保留 + 打开门禁）

- **第一层（块级源码保留）**：Milkdown `preserveSourceCtx = true`。未编辑时 `getMarkdown()` 逐字节等于原文；编辑局部段落时，未触碰块保留原始 Markdown 字符串（如 Setext 标题、`*` 列表、参考式链接），变更块经 Milkdown 内置重解析等价校验后序列化。
- **第二层（打开时 AST 语义门禁）**：`src/document/compatibility.ts` 的 `assessRoundtrip(original, milkdownSerialized)` 使用 `unified + remark-parse + remark-gfm + remark-frontmatter + remark-math` 解析两侧 AST：
  - 规范化纯格式差异：内联引用链接到 URL/定义、脚注编号统一重映射、HTML/数学/fence 内容去外围空白、剥离 `position` 与非语义字段、保留 `start`/`align`/`checked`/`lang`/`meta`/`url`/`title`/`alt` 等真实语义属性；
  - 结构或属性不一致时返回中文原因与节点类型列表，`safe = false`；
  - 应用打开文件时若 `safe = false`，默认以**源码模式**打开并显示非阻塞横幅列出风险原因，用户可显式选择“仍尝试可视化编辑”（满足规范 5.1：无法保证安全时整篇使用源码模式）。
- **大文档分级门禁（M4 性能实测驱动）**：当文档超过 `200,000` 字符时，首屏不在打开关键路径上同步执行全量 `serializeCanonical + assessRoundtrip`（否则 1MB 首开需 ~2045ms 超出 2s 目标）；先依靠 `preserveSource` 块级原文保留完成可视化挂载（未编辑时 `isDirty=false` 绝不写盘），并在打开后 30ms 的后台 tick 执行全量 AST 审计。若审计发现不安全：用户未编辑则自动切到源码保护原文（保持 clean）；用户已开始编辑则绝不回退覆盖其输入，只弹选择横幅。已用双引擎 E2E（`tests/e2e/large-safety.spec.ts`）验证，优化后 1MB 独立冷进程首开 P50 降至 1555ms。

## 后果

- 未编辑打开→关闭→再打开，文件字节完全不变。
- 外部修改、只读、权限不足、编码不支持、快速连续保存都有对应自动化测试且原文件不会被静默破坏。
