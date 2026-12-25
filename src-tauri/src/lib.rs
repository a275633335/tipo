pub mod assets;
pub mod file_ops;
pub mod menu;
pub mod protocol;
pub mod recovery;

#[cfg(debug_assertions)]
mod dev_smoke;

#[cfg(feature = "perf-probe")]
mod perf_probe;

use assets::save_image_bytes;
use file_ops::{
    fingerprint_of, read_markdown_file, write_markdown_file, FileError, FileFingerprint,
    ReadFileResult, Eol, WriteFileResult,
};
use protocol::{decode_request_path, resolve_local_image};
use recovery::{
    delete_draft, list_drafts, now_millis, save_draft, RecoveryDraft,
};
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, Window, WindowEvent,
};

const MAX_TEXT_BYTES: usize = 64 * 1024 * 1024;
const MAX_PATH_LEN: usize = 4096;

pub struct AppState {
    pub allow_close: AtomicBool,
    pub pending_open: Mutex<VecDeque<String>>,
    pub allowed_image_dir: Mutex<Option<PathBuf>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            allow_close: AtomicBool::new(false),
            pending_open: Mutex::new(VecDeque::new()),
            allowed_image_dir: Mutex::new(None),
        }
    }
}

fn lock<'a, T>(m: &'a Mutex<T>) -> Result<MutexGuard<'a, T>, String> {
    m.lock().map_err(|_| "内部状态锁异常".to_string())
}

fn validate_path_str(path: &str) -> Result<(), FileError> {
    if path.trim().is_empty() || path.contains('\0') {
        return Err(FileError::InvalidArgument {
            message: "文件路径为空或包含非法 NUL 字符".into(),
        });
    }
    if path.len() > MAX_PATH_LEN {
        return Err(FileError::InvalidArgument {
            message: "文件路径过长".into(),
        });
    }
    Ok(())
}

fn update_image_root(state: &AppState, file_path: &Path) {
    let dir = file_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .and_then(|p| fs::canonicalize(p).ok());
    if let Ok(mut guard) = state.allowed_image_dir.lock() {
        *guard = dir;
    }
}

#[tauri::command]
fn cmd_read_markdown_file(path: String, state: tauri::State<'_, AppState>) -> Result<ReadFileResult, FileError> {
    validate_path_str(&path)?;
    let result = read_markdown_file(Path::new(&path))?;
    update_image_root(&state, Path::new(&result.path));
    Ok(result)
}

#[tauri::command]
fn cmd_write_markdown_file(
    path: String,
    text: String,
    bom: bool,
    eol: Eol,
    preferred_eol: Eol,
    expected: Option<FileFingerprint>,
    force: bool,
    state: tauri::State<'_, AppState>,
) -> Result<WriteFileResult, FileError> {
    validate_path_str(&path)?;
    if text.len() > MAX_TEXT_BYTES {
        return Err(FileError::InvalidArgument {
            message: "单次保存内容超过 64MB 安全上限".into(),
        });
    }
    let result = write_markdown_file(
        Path::new(&path),
        &text,
        bom,
        eol,
        preferred_eol,
        expected,
        force,
    )?;
    update_image_root(&state, Path::new(&result.path));
    Ok(result)
}

#[tauri::command]
fn cmd_check_file_fingerprint(path: String) -> Result<Option<FileFingerprint>, FileError> {
    validate_path_str(&path)?;
    fingerprint_of(Path::new(&path))
}

#[tauri::command]
fn cmd_set_image_root_dir(path: Option<String>, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let mut guard = lock(&state.allowed_image_dir)?;
    *guard = path
        .as_deref()
        .map(Path::new)
        .and_then(|p| fs::canonicalize(p).ok());
    Ok(())
}

fn recovery_dir<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位应用数据目录：{e}"))?;
    Ok(base.join("recovery"))
}

#[tauri::command]
fn cmd_save_recovery_draft(mut draft: RecoveryDraft, app: AppHandle) -> Result<(), String> {
    if draft.text.len() > MAX_TEXT_BYTES {
        return Err("恢复草稿超过大小上限".into());
    }
    draft.updated_at_ms = now_millis();
    save_draft(&recovery_dir(&app)?, &draft)
}

#[tauri::command]
fn cmd_list_recovery_drafts(app: AppHandle) -> Result<Vec<RecoveryDraft>, String> {
    list_drafts(&recovery_dir(&app)?)
}

#[tauri::command]
fn cmd_delete_recovery_draft(id: String, app: AppHandle) -> Result<(), String> {
    delete_draft(&recovery_dir(&app)?, &id)
}

#[tauri::command]
fn cmd_save_pasted_image(doc_path: String, data: Vec<u8>, ext: String) -> Result<String, FileError> {
    validate_path_str(&doc_path)?;
    save_image_bytes(Path::new(&doc_path), &data, &ext)
}

#[tauri::command]
fn cmd_drain_pending_open_files(state: tauri::State<'_, AppState>) -> Result<Vec<String>, String> {
    let mut queue = lock(&state.pending_open)?;
    Ok(queue.drain(..).collect())
}

#[tauri::command]
fn cmd_confirm_close(window: Window, state: tauri::State<'_, AppState>) -> Result<(), String> {
    state.allow_close.store(true, Ordering::SeqCst);
    window.close().map_err(|e| format!("关闭窗口失败：{e}"))
}

#[tauri::command]
fn cmd_set_window_title(title: String, window: Window) -> Result<(), String> {
    if title.contains('\0') || title.len() > 512 {
        return Err("窗口标题不合法".into());
    }
    window.set_title(&title).map_err(|e| format!("设置窗口标题失败：{e}"))
}

fn is_markdown_file_name(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown")
}

fn cli_open_paths() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|arg| !arg.starts_with('-') && is_markdown_file_name(arg))
        .collect()
}

fn queue_open_paths(app: &AppHandle, paths: Vec<String>) {
    let valid: Vec<String> = paths
        .into_iter()
        .filter(|p| is_markdown_file_name(p) && Path::new(p).is_file())
        .collect();
    if valid.is_empty() {
        return;
    }
    if let Ok(mut queue) = app.state::<AppState>().pending_open.lock() {
        for p in valid {
            queue.push_back(p);
        }
    }
    // 发送信号而非路径列表，前端收到后统一调用 cmd_drain_pending_open_files，保证冷启动不丢事件
    let _ = app.emit("open-files-pending", ());
}

pub fn run() {
    let state = AppState::default();
    for p in cli_open_paths() {
        if let Ok(mut q) = state.pending_open.lock() {
            q.push_back(p);
        }
    }

    let builder = tauri::Builder::default()
        .manage(state)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_uri_scheme_protocol("local-img", |ctx, request| {
            let app = ctx.app_handle();
            let doc_dir = app
                .state::<AppState>()
                .allowed_image_dir
                .lock()
                .ok()
                .and_then(|g| g.clone());

            let response_builder = || tauri::http::Response::builder();
            match doc_dir {
                None => response_builder()
                    .status(403)
                    .header("Content-Security-Policy", "default-src 'none'")
                    .body(Vec::new())
                    .unwrap(),
                Some(dir) => {
                    let candidate = decode_request_path(request.uri().to_string().as_str());
                    match resolve_local_image(&dir, &candidate) {
                        Ok((bytes, mime)) => response_builder()
                            .status(200)
                            .header("Content-Type", mime)
                            .header("Content-Security-Policy", "default-src 'none'; script-src 'none'")
                            .header("X-Content-Type-Options", "nosniff")
                            .header("Cache-Control", "no-store")
                            .body(bytes)
                            .unwrap(),
                        Err(status) => response_builder()
                            .status(status)
                            .header("Content-Type", "text/plain; charset=utf-8")
                            .header("Content-Security-Policy", "default-src 'none'")
                            .body(Vec::new())
                            .unwrap(),
                    }
                }
            }
        })
        .setup(|app| {
            menu::install_native_menu(app.handle())?;
            #[cfg(debug_assertions)]
            dev_smoke::maybe_start(app.handle());
            #[cfg(feature = "perf-probe")]
            perf_probe::maybe_start(app.handle());
            let app_handle = app.handle().clone();
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = window.current_monitor().or_else(|_| window.primary_monitor()) {
                    let mon = monitor.size();
                    let width = ((mon.width as f64 * 0.68).round() as u32)
                        .clamp(960, mon.width.saturating_sub(80).max(960));
                    let height = ((mon.height as f64 * 0.80).round() as u32)
                        .clamp(640, mon.height.saturating_sub(80).max(640));
                    let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize { width, height }));
                    let _ = window.center();
                }
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        if !app_handle
                            .state::<AppState>()
                            .allow_close
                            .load(Ordering::SeqCst)
                        {
                            api.prevent_close();
                            let _ = app_handle.emit("app-close-requested", ());
                        }
                    }
                });
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().0.as_str();
            let action = menu::action_for_menu_id(id).or_else(|| {
                if id == "app:requestClose" {
                    Some("requestClose")
                } else {
                    None
                }
            });
            if let Some(action) = action {
                let _ = app.emit(menu::MENU_ACTION_EVENT, action);
            }
        })
        .invoke_handler(tauri::generate_handler![
            cmd_read_markdown_file,
            cmd_write_markdown_file,
            cmd_check_file_fingerprint,
            cmd_set_image_root_dir,
            cmd_save_recovery_draft,
            cmd_list_recovery_drafts,
            cmd_delete_recovery_draft,
            cmd_save_pasted_image,
            cmd_drain_pending_open_files,
            cmd_confirm_close,
            cmd_set_window_title,
        ]);

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building TIPO");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            let allow = app_handle
                .state::<AppState>()
                .allow_close
                .load(Ordering::SeqCst);
            if !allow {
                api.prevent_exit();
                let _ = app_handle.emit("app-close-requested", ());
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            let paths: Vec<String> = urls
                .into_iter()
                .filter_map(|u| u.to_file_path().ok())
                .map(|p| p.to_string_lossy().to_string())
                .collect();
            queue_open_paths(app_handle, paths);
        }
        _ => {}
    });
}
