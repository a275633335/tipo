use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Eol {
    Lf,
    Crlf,
    Mixed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileFingerprint {
    pub size: u64,
    pub mtime_ms: i64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadFileResult {
    pub path: String,
    pub text: String,
    pub bom: bool,
    pub eol: Eol,
    pub preferred_eol: Eol,
    pub readonly: bool,
    pub fingerprint: FileFingerprint,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteFileResult {
    pub path: String,
    pub fingerprint: FileFingerprint,
    pub bytes_written: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FileError {
    NotFound,
    PermissionDenied { message: String },
    Conflict { current: Option<FileFingerprint> },
    UnsupportedEncoding { message: String },
    InvalidArgument { message: String },
    Io { message: String },
}

impl std::fmt::Display for FileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => write!(f, "文件不存在"),
            Self::PermissionDenied { message } => write!(f, "权限不足：{message}"),
            Self::Conflict { .. } => write!(f, "磁盘文件已被外部修改"),
            Self::UnsupportedEncoding { message } => write!(f, "不支持的编码：{message}"),
            Self::InvalidArgument { message } => write!(f, "参数无效：{message}"),
            Self::Io { message } => write!(f, "文件读写错误：{message}"),
        }
    }
}

impl std::error::Error for FileError {}

fn map_io(err: io::Error, path: &Path) -> FileError {
    match err.kind() {
        io::ErrorKind::NotFound => FileError::NotFound,
        io::ErrorKind::PermissionDenied => FileError::PermissionDenied {
            message: format!("{} ({err})", path.display()),
        },
        _ => FileError::Io {
            message: format!("{}: {err}", path.display()),
        },
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn metadata_mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_readonly_permissions(meta: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        return meta.permissions().mode() & 0o222 == 0 || meta.permissions().readonly();
    }
    #[cfg(not(unix))]
    {
        meta.permissions().readonly()
    }
}

fn fingerprint_from_parts(bytes: &[u8], meta: &fs::Metadata) -> FileFingerprint {
    FileFingerprint {
        size: bytes.len() as u64,
        mtime_ms: metadata_mtime_ms(meta),
        sha256: sha256_hex(bytes),
    }
}

pub fn fingerprint_of(path: &Path) -> Result<Option<FileFingerprint>, FileError> {
    let meta = match fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(map_io(e, path)),
    };
    if !meta.is_file() {
        return Ok(None);
    }
    let bytes = fs::read(path).map_err(|e| map_io(e, path))?;
    Ok(Some(fingerprint_from_parts(&bytes, &meta)))
}

fn detect_eol(bytes: &[u8]) -> (Eol, Eol) {
    let mut crlf = 0usize;
    let mut lf = 0usize;
    let mut cr_only = 0usize;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\r' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                crlf += 1;
                i += 2;
                continue;
            } else {
                cr_only += 1;
            }
        } else if bytes[i] == b'\n' {
            lf += 1;
        }
        i += 1;
    }

    if crlf == 0 && cr_only == 0 {
        (Eol::Lf, Eol::Lf)
    } else if lf == 0 && cr_only == 0 {
        (Eol::Crlf, Eol::Crlf)
    } else {
        let preferred = if crlf > lf { Eol::Crlf } else { Eol::Lf };
        (Eol::Mixed, preferred)
    }
}

pub fn read_markdown_file(path: &Path) -> Result<ReadFileResult, FileError> {
    let meta = fs::metadata(path).map_err(|e| map_io(e, path))?;
    if !meta.is_file() {
        return Err(FileError::InvalidArgument {
            message: format!("目标不是普通文件：{}", path.display()),
        });
    }
    let bytes = fs::read(path).map_err(|e| map_io(e, path))?;

    if bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
        return Err(FileError::UnsupportedEncoding {
            message: "检测到 UTF-16 文件；为避免乱码覆盖原文件，请转换为 UTF-8 后重试".into(),
        });
    }
    let bom = bytes.starts_with(&[0xEF, 0xBB, 0xBF]);
    let payload = if bom { &bytes[3..] } else { &bytes[..] };
    let decoded = std::str::from_utf8(payload).map_err(|_| FileError::UnsupportedEncoding {
        message: "文件包含非 UTF-8 字节；为避免乱码，已拒绝以富文本打开".into(),
    })?;

    let (eol, preferred_eol) = detect_eol(payload);
    let text = decoded.replace("\r\n", "\n");
    let readonly = is_readonly_permissions(&meta);
    let fingerprint = fingerprint_from_parts(&bytes, &meta);

    Ok(ReadFileResult {
        path: path.to_string_lossy().to_string(),
        text,
        bom,
        eol,
        preferred_eol,
        readonly,
        fingerprint,
    })
}

fn encode_text(text: &str, bom: bool, target_eol: Eol) -> Vec<u8> {
    let lf = text.replace("\r\n", "\n");
    let body = if target_eol == Eol::Crlf {
        lf.replace('\n', "\r\n")
    } else {
        lf
    };
    let mut out = Vec::with_capacity(body.len() + if bom { 3 } else { 0 });
    if bom {
        out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    out.extend_from_slice(body.as_bytes());
    out
}

struct TempGuard {
    path: PathBuf,
    active: bool,
}

impl Drop for TempGuard {
    fn drop(&mut self) {
        if self.active {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn create_unique_temp(parent: &Path, stem: &str) -> Result<(File, TempGuard), FileError> {
    for _ in 0..100 {
        let n = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(".{stem}.{}.{n}.tmp", std::process::id()));
        match OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(file) => {
                let guard = TempGuard {
                    path: candidate,
                    active: true,
                };
                return Ok((file, guard));
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(map_io(e, &candidate)),
        }
    }
    Err(FileError::Io {
        message: "无法创建唯一的临时文件".into(),
    })
}

pub(crate) fn write_bytes_atomic(target: &Path, payload: &[u8]) -> Result<(), FileError> {
    let parent = target.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    let parent_meta = fs::metadata(parent).map_err(|e| map_io(e, parent))?;
    if !parent_meta.is_dir() {
        return Err(FileError::InvalidArgument {
            message: format!("目标目录无效：{}", parent.display()),
        });
    }

    let existing_meta = fs::metadata(target).ok();
    let stem = target
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".into());

    // 解析符号链接目标，避免替换符号链接本身；新文件保持给定路径
    let real_target = if target.exists() {
        fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf())
    } else {
        target.to_path_buf()
    };
    let real_parent = real_target.parent().unwrap_or(parent);

    let (mut file, mut guard) = create_unique_temp(real_parent, &stem)?;
    file.write_all(payload).map_err(|e| map_io(e, &guard.path))?;
    file.sync_all().map_err(|e| map_io(e, &guard.path))?;
    drop(file);

    if let Some(meta) = &existing_meta {
        let perms = meta.permissions();
        fs::set_permissions(&guard.path, perms).map_err(|e| map_io(e, &guard.path))?;
    }

    replace_file(&guard.path, &real_target).map_err(|e| map_io(e, &real_target))?;
    guard.active = false;

    if let Ok(dir_file) = File::open(real_parent) {
        let _ = dir_file.sync_all();
    }
    Ok(())
}

#[cfg(unix)]
fn replace_file(tmp: &Path, target: &Path) -> io::Result<()> {
    fs::rename(tmp, target)
}

#[cfg(windows)]
fn replace_file(tmp: &Path, target: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let src: Vec<u16> = tmp.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let dst: Vec<u16> = target.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let ok = unsafe { MoveFileExW(src.as_ptr(), dst.as_ptr(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH) };
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(any(unix, windows)))]
fn replace_file(tmp: &Path, target: &Path) -> io::Result<()> {
    fs::rename(tmp, target)
}

pub fn write_markdown_file(
    path: &Path,
    text: &str,
    bom: bool,
    eol: Eol,
    preferred_eol: Eol,
    expected: Option<FileFingerprint>,
    force: bool,
) -> Result<WriteFileResult, FileError> {
    let existing_meta = match fs::metadata(path) {
        Ok(meta) => Some(meta),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(map_io(e, path)),
    };

    if let Some(meta) = &existing_meta {
        if is_readonly_permissions(meta) {
            return Err(FileError::PermissionDenied {
                message: format!("文件为只读或当前用户没有写权限：{}", path.display()),
            });
        }
    }

    if !force {
        if let Some(expected_fp) = &expected {
            let current_fp = fingerprint_of(path)?;
            match current_fp {
                Some(cur) => {
                    if &cur.sha256 != &expected_fp.sha256 {
                        return Err(FileError::Conflict { current: Some(cur) });
                    }
                }
                None => return Err(FileError::Conflict { current: None }),
            }
        }
    }

    let target_eol = match (eol, preferred_eol) {
        (Eol::Mixed, p) if p != Eol::Mixed => p,
        (Eol::Mixed, _) => Eol::Lf,
        (e, _) => e,
    };
    let payload = encode_text(text, bom, target_eol);
    write_bytes_atomic(path, &payload)?;

    let written = fs::read(path).map_err(|e| map_io(e, path))?;
    let meta = fs::metadata(path).map_err(|e| map_io(e, path))?;
    Ok(WriteFileResult {
        path: path.to_string_lossy().to_string(),
        bytes_written: written.len() as u64,
        fingerprint: fingerprint_from_parts(&written, &meta),
    })
}
