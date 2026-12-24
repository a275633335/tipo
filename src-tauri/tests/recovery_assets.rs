use markdown_editor_lib::assets::save_image_bytes;
use markdown_editor_lib::file_ops::{Eol, FileError, FileFingerprint};
use markdown_editor_lib::protocol::resolve_local_image;
use markdown_editor_lib::recovery::{delete_draft, list_drafts, save_draft, RecoveryDraft};
use std::fs;

#[test]
fn recovery_drafts_crud_and_path_traversal_guard() {
    let dir = tempfile::tempdir().unwrap();
    let recovery_dir = dir.path().join("recovery");

    let d1 = RecoveryDraft {
        id: "draft-1".into(),
        path: None,
        text: "未命名草稿".into(),
        bom: false,
        eol: "lf".into(),
        preferred_eol: Eol::Lf,
        fingerprint: None,
        updated_at_ms: 1000,
    };
    save_draft(&recovery_dir, &d1).unwrap();
    assert_eq!(list_drafts(&recovery_dir).unwrap().len(), 1);

    let mut d1_new = d1.clone();
    d1_new.text = "未命名草稿（更新）".into();
    d1_new.updated_at_ms = 2000;
    save_draft(&recovery_dir, &d1_new).unwrap();

    let fp = FileFingerprint { size: 10, mtime_ms: 123, sha256: "a".repeat(64) };
    let d2 = RecoveryDraft {
        id: "draft-2".into(),
        path: Some("/tmp/a.md".into()),
        text: "另一个".into(),
        bom: true,
        eol: "crlf".into(),
        preferred_eol: Eol::Crlf,
        fingerprint: Some(fp),
        updated_at_ms: 3000,
    };
    save_draft(&recovery_dir, &d2).unwrap();

    // 损坏文件不影响其它草稿恢复
    fs::write(recovery_dir.join("broken.json"), b"{not json").unwrap();

    let all = list_drafts(&recovery_dir).unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].id, "draft-2", "newest updated_at_ms first");
    assert_eq!(all[1].text, "未命名草稿（更新）");

    assert!(save_draft(&recovery_dir, &RecoveryDraft { id: "../escape".into(), ..d1.clone() }).is_err());
    assert!(delete_draft(&recovery_dir, "../escape").is_err());

    delete_draft(&recovery_dir, "draft-1").unwrap();
    delete_draft(&recovery_dir, "draft-1").unwrap(); // 幂等
    assert_eq!(list_drafts(&recovery_dir).unwrap().len(), 1);
}

#[test]
fn pasted_images_saved_to_assets_without_overwrite_and_safe_ext() {
    let dir = tempfile::tempdir().unwrap();
    let doc = dir.path().join("中文 doc.md");
    fs::write(&doc, "# hi").unwrap();

    let rel1 = save_image_bytes(&doc, b"png-one", "png").unwrap();
    assert!(rel1.starts_with("assets/"), "expected relative assets/ path, got {rel1}");
    assert!(rel1.ends_with(".png"));
    let abs1 = dir.path().join(&rel1);
    assert_eq!(fs::read(&abs1).unwrap(), b"png-one");

    // 连续快速写入大量同名时刻图片，绝不覆盖
    let mut paths = std::collections::HashSet::new();
    for i in 0..25 {
        let content = format!("bytes-{i}");
        let rel = save_image_bytes(&doc, content.as_bytes(), "jpeg").unwrap();
        assert!(paths.insert(rel.clone()), "duplicate filename generated: {rel}");
        assert_eq!(fs::read(dir.path().join(&rel)).unwrap(), content.as_bytes());
    }

    assert!(matches!(
        save_image_bytes(&doc, b"<script>", "svg").unwrap_err(),
        FileError::InvalidArgument { .. }
    ));
    assert!(matches!(
        save_image_bytes(&doc, b"x", "../evil").unwrap_err(),
        FileError::InvalidArgument { .. }
    ));
}

#[test]
fn local_image_protocol_blocks_escape_symlink_and_non_images() {
    let outer = tempfile::tempdir().unwrap();
    let doc_dir = outer.path().join("docs");
    fs::create_dir_all(&doc_dir).unwrap();
    let inside_png = doc_dir.join("pic.png");
    fs::write(&inside_png, b"png-data").unwrap();

    let outside_png = outer.path().join("secret.png");
    fs::write(&outside_png, b"secret-image").unwrap();

    let inside_txt = doc_dir.join("notes.txt");
    fs::write(&inside_txt, b"not an image").unwrap();

    let (bytes, mime) = resolve_local_image(&doc_dir, &inside_png).expect("inside image allowed");
    assert_eq!(bytes, b"png-data");
    assert_eq!(mime, "image/png");

    // 相对 ../ 越界拒绝
    assert_eq!(resolve_local_image(&doc_dir, &outer.path().join("secret.png")).unwrap_err(), 403);

    // 非图片扩展名拒绝
    assert_eq!(resolve_local_image(&doc_dir, &inside_txt).unwrap_err(), 403);

    #[cfg(unix)]
    {
        let link = doc_dir.join("sneaky.png");
        std::os::unix::fs::symlink(&outside_png, &link).unwrap();
        assert_eq!(resolve_local_image(&doc_dir, &link).unwrap_err(), 403, "symlink escaping doc dir must be blocked");
    }
}
