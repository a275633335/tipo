use markdown_editor_lib::file_ops::{
    fingerprint_of, read_markdown_file, write_markdown_file, Eol, FileError,
};
use std::fs;
use std::path::Path;

fn tmpdir() -> tempfile::TempDir {
    tempfile::tempdir().expect("create temp dir")
}

fn write_with_defaults(
    path: &Path,
    text: &str,
    bom: bool,
    eol: Eol,
    expected: Option<markdown_editor_lib::file_ops::FileFingerprint>,
) -> Result<markdown_editor_lib::file_ops::WriteFileResult, FileError> {
    write_markdown_file(path, text, bom, eol, eol, expected, false)
}

#[test]
fn empty_file_and_basic_roundtrip() {
    let dir = tmpdir();
    let path = dir.path().join("empty.md");
    fs::write(&path, b"").unwrap();

    let read = read_markdown_file(&path).expect("read empty file");
    assert_eq!(read.text, "");
    assert!(!read.bom);
    assert_eq!(read.eol, Eol::Lf);
    assert_eq!(read.preferred_eol, Eol::Lf);
    assert!(!read.readonly);
    assert_eq!(read.fingerprint.size, 0);
    assert_eq!(read.fingerprint.sha256.len(), 64);

    let text = "# 你好\n\n正文 world\n";
    let saved = write_with_defaults(&path, text, false, Eol::Lf, Some(read.fingerprint))
        .expect("save text");
    assert_eq!(fs::read_to_string(&path).unwrap(), text);
    assert_eq!(saved.fingerprint.size, text.len() as u64);
    assert_eq!(saved.fingerprint.sha256, fingerprint_of(&path).unwrap().unwrap().sha256);

    let read2 = read_markdown_file(&path).unwrap();
    assert_eq!(read2.text, text);
}

#[test]
fn bom_and_crlf_preserved_exactly_on_disk() {
    let dir = tmpdir();
    let path = dir.path().join("crlf-bom.md");
    let mut raw = vec![0xEF, 0xBB, 0xBF];
    raw.extend_from_slice(b"# Title\r\n\r\nline1\r\nline2\r\n");
    fs::write(&path, &raw).unwrap();

    let read = read_markdown_file(&path).unwrap();
    assert!(read.bom);
    assert_eq!(read.eol, Eol::Crlf);
    assert_eq!(read.text, "# Title\n\nline1\nline2\n");

    // 未编辑文本写回应与原字节完全一致
    write_with_defaults(&path, &read.text, read.bom, read.eol, Some(read.fingerprint)).unwrap();
    assert_eq!(fs::read(&path).unwrap(), raw);

    // 编辑后仍保留 BOM 与 CRLF
    write_with_defaults(&path, &format!("{}\n追加行\n", read.text), read.bom, read.eol, None).unwrap();
    let after = fs::read(&path).unwrap();
    assert!(after.starts_with(&[0xEF, 0xBB, 0xBF]));
    let after_str = String::from_utf8(after[3..].to_vec()).unwrap();
    assert_eq!(after_str, "# Title\r\n\r\nline1\r\nline2\r\n\r\n追加行\r\n");
    assert!(!after_str.replace("\r\n", "").contains('\r'));
}

#[test]
fn mixed_eol_policy_uses_dominant_eol_when_edited() {
    let dir = tmpdir();
    let path = dir.path().join("mixed.md");
    let raw = b"a\r\nb\nc\r\nd\r\ne\n"; // 3 CRLF, 2 LF -> mixed, preferred CRLF
    fs::write(&path, raw).unwrap();
    let read = read_markdown_file(&path).unwrap();
    assert_eq!(read.eol, Eol::Mixed);
    assert_eq!(read.preferred_eol, Eol::Crlf);

    let preferred = read.preferred_eol.clone();
    write_markdown_file(&path, "甲\n乙\n", false, Eol::Mixed, preferred, None, true).unwrap();
    assert_eq!(fs::read(&path).unwrap(), "甲\r\n乙\r\n".as_bytes());
}

#[test]
fn non_utf8_and_utf16_rejected_and_never_overwritten() {
    let dir = tmpdir();
    let utf16 = dir.path().join("utf16.md");
    let mut raw16 = vec![0xFF, 0xFE];
    raw16.extend_from_slice(b"#\0 \0H\0i\0");
    fs::write(&utf16, &raw16).unwrap();
    let err = read_markdown_file(&utf16).unwrap_err();
    assert!(matches!(err, FileError::UnsupportedEncoding { .. }));
    assert_eq!(fs::read(&utf16).unwrap(), raw16);

    let bad = dir.path().join("bad-utf8.md");
    fs::write(&bad, [0x48, 0x69, 0xFF, 0xFE]).unwrap();
    let err2 = read_markdown_file(&bad).unwrap_err();
    assert!(matches!(err2, FileError::UnsupportedEncoding { .. }));
}

#[test]
fn chinese_and_space_paths_work() {
    let dir = tmpdir();
    let sub = dir.path().join("中文 目录 with space");
    fs::create_dir_all(&sub).unwrap();
    let path = sub.join("我的 笔记.markdown");
    write_markdown_file(&path, "# 标题\n\n内容\n", false, Eol::Lf, Eol::Lf, None, true).unwrap();
    let read = read_markdown_file(&path).unwrap();
    assert_eq!(read.text, "# 标题\n\n内容\n");
    assert_eq!(read.path, path.to_string_lossy());
}

#[test]
fn external_modification_conflict_blocks_silent_overwrite() {
    let dir = tmpdir();
    let path = dir.path().join("conflict.md");
    fs::write(&path, "v1").unwrap();
    let r1 = read_markdown_file(&path).unwrap();

    // 外部程序修改了文件
    fs::write(&path, "external v2").unwrap();

    let err = write_with_defaults(&path, "my local edit", false, Eol::Lf, Some(r1.fingerprint.clone())).unwrap_err();
    assert!(matches!(err, FileError::Conflict { current: Some(_) }));
    assert_eq!(fs::read_to_string(&path).unwrap(), "external v2");

    // 显式确认覆盖后才允许写入
    let forced = write_markdown_file(&path, "confirmed overwrite", false, Eol::Lf, Eol::Lf, Some(r1.fingerprint), true).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "confirmed overwrite");
    assert_eq!(fingerprint_of(&path).unwrap().unwrap().sha256, forced.fingerprint.sha256);
}

#[test]
fn missing_expected_on_deleted_file_conflict_or_create_explicit() {
    let dir = tmpdir();
    let path = dir.path().join("deleted-externally.md");
    fs::write(&path, "hello").unwrap();
    let fp = fingerprint_of(&path).unwrap();
    fs::remove_file(&path).unwrap();

    // 文件被外部删除时，非 force 写入视为冲突（防止用户不知情下重建覆盖语义混乱）
    let err = write_with_defaults(&path, "new text", false, Eol::Lf, fp).unwrap_err();
    assert!(matches!(err, FileError::Conflict { current: None }));
    assert!(!path.exists());

    // 强制保存可重新创建
    write_markdown_file(&path, "new text", false, Eol::Lf, Eol::Lf, None, true).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), "new text");
}

#[cfg(unix)]
#[test]
fn readonly_file_rejected_even_with_force_and_no_temp_files_left() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tmpdir();
    let path = dir.path().join("readonly.md");
    fs::write(&path, "original").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o444)).unwrap();

    let fp = fingerprint_of(&path).unwrap();
    let err = write_markdown_file(&path, "attempt", false, Eol::Lf, Eol::Lf, fp, true).unwrap_err();
    assert!(matches!(err, FileError::PermissionDenied { .. }), "expected PermissionDenied, got {err:?}");

    assert_eq!(fs::read_to_string(&path).unwrap(), "original");
    let entries: Vec<_> = fs::read_dir(dir.path()).unwrap().collect();
    assert_eq!(entries.len(), 1, "no temporary files must remain in directory");

    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
}

#[cfg(unix)]
#[test]
fn unix_permissions_preserved_after_atomic_replace() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tmpdir();
    let path = dir.path().join("mode.md");
    fs::write(&path, "old").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();

    write_markdown_file(&path, "new content", false, Eol::Lf, Eol::Lf, None, true).unwrap();
    let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o640);
}

#[test]
fn rapid_serialized_saves_end_with_latest_snapshot() {
    let dir = tmpdir();
    let path = dir.path().join("rapid.md");
    fs::write(&path, "start").unwrap();
    let mut fp = fingerprint_of(&path).unwrap().unwrap();
    for i in 0..30 {
        let text = format!("snapshot #{i}\n第{i}行\n");
        let res = write_with_defaults(&path, &text, false, Eol::Lf, Some(fp.clone())).expect("chained save must succeed");
        fp = res.fingerprint;
    }
    assert_eq!(fs::read_to_string(&path).unwrap(), "snapshot #29\n第29行\n");
    let leftover_tmp = fs::read_dir(dir.path())
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().contains(".tmp"))
        .count();
    assert_eq!(leftover_tmp, 0);
}

#[test]
fn read_missing_file_returns_not_found() {
    let dir = tmpdir();
    let path = dir.path().join("missing.md");
    let err = read_markdown_file(&path).unwrap_err();
    assert!(matches!(err, FileError::NotFound));
    assert!(fingerprint_of(&path).unwrap().is_none());
}
