use crate::file_ops::FileError;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static IMAGE_SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_IMAGE_BYTES: usize = 50 * 1024 * 1024;

pub fn save_image_bytes(doc_path: &Path, bytes: &[u8], ext: &str) -> Result<String, FileError> {
    let normalized = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    let allowed = matches!(normalized.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp");
    if !allowed {
        return Err(FileError::InvalidArgument {
            message: format!("不支持的图片格式：{ext}（仅支持 PNG/JPEG/GIF/WebP/BMP）"),
        });
    }
    if bytes.is_empty() {
        return Err(FileError::InvalidArgument {
            message: "图片数据为空".into(),
        });
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(FileError::InvalidArgument {
            message: "图片过大（超过 50MB），已拒绝保存".into(),
        });
    }

    let parent = doc_path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    let assets_dir = parent.join("assets");
    fs::create_dir_all(&assets_dir).map_err(|e| FileError::Io {
        message: format!("创建资源目录 {} 失败：{e}", assets_dir.display()),
    })?;

    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    for _ in 0..2000 {
        let seq = IMAGE_SEQ.fetch_add(1, Ordering::Relaxed);
        let file_name = format!("image-{millis:x}-{seq:x}.{normalized}");
        let dest = assets_dir.join(&file_name);
        // create_new(true) 保证绝不覆盖任何已存在的同名文件
        match OpenOptions::new().write(true).create_new(true).open(&dest) {
            Ok(mut f) => {
                if let Err(e) = f.write_all(bytes).and_then(|_| f.sync_all()) {
                    drop(f);
                    let _ = fs::remove_file(&dest);
                    return Err(FileError::Io {
                        message: format!("写入图片失败：{e}"),
                    });
                }
                return Ok(format!("assets/{file_name}"));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => {
                return Err(FileError::Io {
                    message: format!("保存图片失败：{e}"),
                });
            }
        }
    }

    Err(FileError::Io {
        message: "生成不冲突的图片文件名失败".into(),
    })
}
