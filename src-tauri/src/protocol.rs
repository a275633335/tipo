use std::fs;
use std::path::{Path, PathBuf};

const MAX_IMAGE_BYTES: u64 = 50 * 1024 * 1024;

fn mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        "avif" => Some("image/avif"),
        "ico" => Some("image/x-icon"),
        _ => None,
    }
}

pub fn resolve_local_image(doc_dir: &Path, candidate: &Path) -> Result<(Vec<u8>, &'static str), u16> {
    let ext = candidate
        .extension()
        .and_then(|s| s.to_str())
        .ok_or(403u16)?;
    let mime = mime_for_ext(ext).ok_or(403u16)?;

    let canon_doc = fs::canonicalize(doc_dir).map_err(|_| 403u16)?;
    let canon_candidate = fs::canonicalize(candidate).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            404u16
        } else {
            403u16
        }
    })?;

    if !canon_candidate.starts_with(&canon_doc) {
        return Err(403);
    }

    let meta = fs::metadata(&canon_candidate).map_err(|_| 404u16)?;
    if !meta.is_file() || meta.len() > MAX_IMAGE_BYTES {
        return Err(403);
    }

    let bytes = fs::read(&canon_candidate).map_err(|_| 403u16)?;
    Ok((bytes, mime))
}

pub fn percent_decode(input: &str) -> Vec<u8> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = hex_val(bytes[i + 1]);
            let lo = hex_val(bytes[i + 2]);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    out
}

pub fn decode_request_path(uri: &str) -> PathBuf {
    // 支持 local-img://localhost/<path> 与 http://local-img.localhost/<path>
    let path_part = if let Some(rest) = uri.strip_prefix("local-img://localhost") {
        rest
    } else if let Some(rest) = uri.strip_prefix("http://local-img.localhost") {
        rest
    } else if let Some(rest) = uri.strip_prefix("https://local-img.localhost") {
        rest
    } else {
        uri
    };
    let without_query = path_part.split('?').next().unwrap_or(path_part);
    let decoded = String::from_utf8_lossy(&percent_decode(without_query)).to_string();
    PathBuf::from(decoded)
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
