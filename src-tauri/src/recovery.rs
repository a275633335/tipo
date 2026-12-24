use crate::file_ops::{write_bytes_atomic, Eol, FileFingerprint};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryDraft {
    pub id: String,
    pub path: Option<String>,
    pub text: String,
    pub bom: bool,
    pub eol: String,
    pub preferred_eol: Eol,
    pub fingerprint: Option<FileFingerprint>,
    pub updated_at_ms: i64,
}

pub fn validate_draft_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 80 {
        return Err("恢复草稿 ID 长度无效".into());
    }
    if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("恢复草稿 ID 包含非法字符".into());
    }
    Ok(())
}

fn draft_file_path(dir: &Path, id: &str) -> Result<PathBuf, String> {
    validate_draft_id(id)?;
    Ok(dir.join(format!("{id}.json")))
}

pub fn save_draft(dir: &Path, draft: &RecoveryDraft) -> Result<(), String> {
    let path = draft_file_path(dir, &draft.id)?;
    fs::create_dir_all(dir).map_err(|e| format!("创建恢复目录失败：{e}"))?;
    let json = serde_json::to_vec_pretty(draft).map_err(|e| format!("序列化恢复草稿失败：{e}"))?;
    write_bytes_atomic(&path, &json).map_err(|e| e.to_string())
}

pub fn list_drafts(dir: &Path) -> Result<Vec<RecoveryDraft>, String> {
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let entries = fs::read_dir(dir).map_err(|e| format!("读取恢复目录失败：{e}"))?;
    let mut drafts = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Ok(content) = fs::read_to_string(&path) else {
            eprintln!("[recovery] 跳过无法读取的草稿文件：{}", path.display());
            continue;
        };
        match serde_json::from_str::<RecoveryDraft>(&content) {
            Ok(d) => drafts.push(d),
            Err(err) => {
                eprintln!("[recovery] 跳过损坏的恢复草稿 {}：{err}", path.display());
            }
        }
    }
    drafts.sort_by(|a, b| b.updated_at_ms.cmp(&a.updated_at_ms));
    Ok(drafts)
}

pub fn delete_draft(dir: &Path, id: &str) -> Result<(), String> {
    let path = draft_file_path(dir, id)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除恢复草稿失败：{e}")),
    }
}

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
