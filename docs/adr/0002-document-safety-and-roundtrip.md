# ADR 0002：文档会话、无损打开与原子安全保存

状态：已采纳（2026-12-24）

## 背景

规范要求：未编辑文件不自动改写；BOM/CRLF 保留，混合换行有明确策略；不支持编码不得以乱码覆盖；磁盘外部修改不得静默覆盖；保存串行化防旧快照覆盖；写入失败保留原文件、内存内容与恢复副本；对无法无损处理的内容保留原文并使用源码模式。

## 决策

### 1. 字节与编码层（Rust 独占磁盘读写）

- 前端不直接调用通用 `fs` 插件写文件；所有读写经自定义 Rust 命令 `read_markdown_file`、`write_markdown_file`，IPC 参数与返回值均强类型并做边界校验。
- `read_markdown_file` 读取原始字节：
  - `FF FE` 或 `FE FF` 开头判定为 UTF-16，直接返回结构化错误 `unsupportedEncoding`，不以乱码打开；
  - 严格按 UTF-8 解码（`String::from_utf8` 失败同样返回 `unsupportedEncoding`）；允许 `EF BB BF` BOM，去除后交给会话并记录 `bom: true`；
  - 统计 `\r\n` 与孤立 `\n`：全 LF → `lf`；全 CRLF → `crlf`；两者皆有 → `mixed`。
  - 计算 `FileFingerprint { size, mtimeMs, sha256 }` 作为磁盘版本标识（mtime 粒度在某些文件系统不足，SHA-256 内容哈希为准）。
- 换行策略：
  - 编辑器内部与序列化统一使用 `\n`（CM6 同样 `\n`），保证内存比较简单可靠。
  - 写盘时若会话 EOL 为 `crlf`，将 `\n` 转为 `\r\n`；若为 `lf` 原样写出。
  - **混合换行明确策略**：内存不保留逐行混杂换行（编辑后无法可靠界定原换行归属），若 `eol == mixed` 默认采用文件中占多数的换行格式（平局用 LF）作为目标 EOL，并在状态栏明确显示 `混合换行 → 保存统一为 CRLF/LF`。若文件从未被编辑则永不触发写入，原字节不变。
  - BOM 按会话 `bom` 标志原样保留。
- 路径支持任意 UTF-8 路径（中文、空格），扩展名校验在打开对话框默认 `.md`/`.markdown`，写入不强制改用户指定名（另存为对话框默认补 `.md`）。

### 2. 原子写入与冲突防护（`atomic_write.rs`）

`write_markdown_file(path, text, bom, eol, expectedFingerprint: Option<Fingerprint>, force: bool)` 流程：
1. 若目标已存在且非 `force`：读取当前磁盘指纹，与 `expectedFingerprint` 比对，不一致立即返回 `{ kind: "conflict" }`，不写任何字节。
2. 若目标存在且权限只读（Unix mode 无写位或 `metadata.permissions().readonly()`），提前返回 `permissionDenied`，临时文件不残留。
3. 在**目标同目录**创建唯一临时文件 `.md-editor-<pid>-<counter>.tmp`（`create_new(true)` 防碰撞）：
   - 写入全部字节 → `file.sync_all()` → 若原文件存在则复制原 Unix 权限位；
   - 失败则删除临时文件并返回错误，原文件不动。
4. 平台适配替换：
   - Unix：`fs::rename(tmp, target)` 原子替换，随后尽力 `fsync` 父目录句柄；
   - Windows：优先 `ReplaceFileW`（REPLACEFILE_WRITE_THROUGH 语义由系统处理），不支持时回退 `MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)`，在替换前把原文件字节备份进内存（受文件大小上限保护），若替换失败尝试写回原文件以最大化恢复能力。
5. 返回新文件指纹与写入字节数。

### 3. 文档会话（`src/document/session.ts`）

字段：`path: string | null`、`originalText: string`（打开时原文，LF 规范化后的文本；未编辑判定基准）、`lastSavedText: string`（最后一次成功写盘时的 LF 文本）、`bom`、`eol`、`eolMixed`、`preferredEol`、`fingerprint: FileFingerprint | null`、`mode: 'visual' | 'source'`、`revision: number`（每次内容变更 +1）、`savedRevision: number`、`visuallyDirty` 等。
- `isDirty = currentText !== lastSavedText || modeDirty`；只有 `dirty` 为真才触发保存与关闭确认。
- **未编辑绝不写盘**：打开时不启动编辑器改写原文；`lastSavedText` 初始化为打开时文本，未编辑时 `currentText === lastSavedText`，自动保存与关闭保存均直接跳过磁盘 I/O。
- 另存为成功后更新 `path`、`fingerprint`、`lastSavedText`、`savedRevision` 并清除对应恢复草稿。

### 4. 保存协调器（`src/document/saveCoordinator.ts`）

- 所有保存请求进入单一 Promise 链串行执行；链上永远只保留“最新待写快照”。
- 每次写入携带发起时 `revision` 与快照文本：写盘成功后，**仅当会话当前 `revision === snapshot.revision`** 才清除 dirty（更新 `lastSavedText`）；若期间用户又输入了新内容，`revision` 已前进，保持 dirty 并在自动保存开启时安排下一轮写入。因此旧快照永远不会覆盖新内容，也不会把未保存的新输入误标为“已保存”。
- 外部修改冲突：Rust 返回 `conflict` 后进入 `conflicted` 状态并暂停自动保存，弹出非阻塞冲突横幅提供：
  - **重新加载**：读取磁盘最新内容与指纹替换会话（若有本地未保存修改需用户二次确认或先保留本地副本到恢复草稿）；
  - **另存为…**：走 Save As 对话框写入新路径；
  - **确认覆盖**：`force: true` 显式覆盖（用户明确点击）。
- 写入失败（只读、权限、磁盘满等）：显示具体原因横幅，保持 dirty，更新恢复草稿，绝不更新 `lastSavedText`。
- 自动保存：监听文档变更，停止输入 800ms 后若 `path != null && dirty && !conflicted` 触发保存；未命名文档不自动弹保存框，而是每 800ms 防抖写恢复草稿（携带原路径（若有）、BOM、EOL、指纹、时间戳）到应用数据目录 `recovery/`。有路径文档也同步写恢复草稿，成功正式保存后清除；启动时 `list_recovery_drafts` 检查未清理草稿提示恢复。

### 5. 往返安全分类（`src/document/compatibility.ts`）

- 打开文件时用与 Milkdown 一致的 remark 生态（`unified + remark-parse + remark-gfm + remark-frontmatter + remark-math`）解析**原文 AST A** 与“经 Milkdown 解析→序列化后的文本”的 **AST B**，剥离 `position` 与纯格式差异（如列表序号符、强调符 `*` vs `_`、链接定义归一化由 remark AST 天然处理）后做结构语义比较；并显式扫描已知高风险节点/结构（如 footnote、definition list、复杂原始 HTML 内嵌 Markdown、Milkdown 丢字的表格语法等）。
- 若语义等价且不含高风险结构 → `visualSafe: true`，进入 Milkdown 可视化编辑；未编辑保存仍保留原字节序列。
- 若不等价或含无法确认无损的结构 → `visualSafe: false`，默认进入源码模式并在顶栏下方显示说明横幅（列出检测到的特性，提供“仍尝试可视化编辑”的显式用户选择按钮），满足“对无法无损处理的内容，保留原文并提示使用源码模式；若无法保证安全，整篇文件使用源码模式”。

## 后果

- 数据安全有明确的分层保证：Rust 原子写 + 乐观指纹并发控制 + 前端串行 revision 协调 + 恢复草稿兜底 + AST 级可视化安全门禁。
- 混合换行文件在被实际编辑并保存后换行符会统一（界面已明示）；这是内容安全优先下的可解释取舍。
