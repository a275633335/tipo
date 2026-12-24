//! 仅调试构建启用的真窗口冒烟驱动：通过环境变量 MD_EDITOR_SMOKE_OUT 显式开启。
//! 在真实 WKWebView 中执行前端控制器与 Tauri IPC，并在 Rust 侧核对真实磁盘字节后退出。
//! Release 构建完全不包含本模块（cfg(debug_assertions) 门控）。

use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

fn eval_sync(window: &WebviewWindow, js: &str, timeout: Duration) -> Result<String, String> {
    let (tx, rx) = mpsc::channel::<String>();
    window
        .eval_with_callback(js.to_string(), move |res| {
            let _ = tx.send(res);
        })
        .map_err(|e| format!("eval_with_callback 调用失败：{e}"))?;
    rx.recv_timeout(timeout)
        .map_err(|_| format!("等待 WKWebView JS 返回值超时（{}s）：{}", timeout.as_secs(), js.chars().take(80).collect::<String>()))
}

fn eval_json(window: &WebviewWindow, expr: &str) -> Result<Value, String> {
    let js = format!("JSON.stringify((() => {{ try {{ return ({expr}); }} catch (e) {{ return {{ __evalError: String(e) }}; }} }})())");
    let raw = eval_sync(window, &js, Duration::from_secs(10))?;
    let outer: Value = serde_json::from_str(&raw).map_err(|e| format!("外层 JSON 解析失败 {e}：{raw}"))?;
    let inner_str = outer.as_str().unwrap_or(raw.as_str());
    serde_json::from_str(inner_str).map_err(|e| format!("内层 JSON 解析失败 {e}：{inner_str}"))
}

fn write_report_and_exit(app: &AppHandle, out_path: &PathBuf, report: &Value, code: i32) {
    if let Ok(text) = serde_json::to_string_pretty(report) {
        let _ = fs::write(out_path, text);
    }
    app.exit(code);
}

pub fn maybe_start(app: &AppHandle) {
    let Ok(out_str) = std::env::var("MD_EDITOR_SMOKE_OUT") else {
        return;
    };
    let out_path = PathBuf::from(out_str);
    let app_handle = app.clone();

    thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(180);
        let window = loop {
            if Instant::now() > deadline {
                write_report_and_exit(&app_handle, &out_path, &json!({ "fatal": "超时：未找到 main 窗口" }), 1);
                return;
            }
            if let Some(w) = app_handle.get_webview_window("main") {
                break w;
            }
            thread::sleep(Duration::from_millis(200));
        };

        // 注入并启动页面内冒烟脚本（等待应用实例出现后自动执行）
        let bootstrap_js = r#"
(() => {
  if (window.__smokeState) return 'already-started';
  window.__smokeState = { stage: 'waiting-app', errors: [] };
  window.addEventListener('error', (e) => {
    window.__smokeState.errors.push(String(e.message || e.error));
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, timeoutMs, label) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      try { const v = fn(); if (v) return v; } catch (_) {}
      await sleep(150);
    }
    throw new Error('waitFor timeout: ' + label);
  };

  (async () => {
    try {
      await waitFor(() => window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke, 20000, 'tauri internals');
      await waitFor(() => window.__markdownEditorApp, 30000, 'app controller');
      const app = window.__markdownEditorApp;
      await waitFor(() => app.getSession().path, 20000, 'initial cli file opened');

      const path = app.getSession().path;
      const s = {
        stage: 'running',
        initial: {
          path,
          title: document.title,
          outlineCount: document.querySelectorAll('.outline-item').length,
          tableCount: document.querySelectorAll('.ProseMirror table').length,
          checkboxCount: document.querySelectorAll('.milkdown-task-checkbox').length,
          mode: app.getSession().mode,
          bom: app.getSession().bom,
          eol: app.getSession().eol,
          isDirty: app.getSession().isDirty,
          uneditedTextMatchesMarkdown: app.getVisualEditor().getMarkdown().includes('真实桌面冒烟文档'),
        },
        errors: [],
      };
      window.__smokeState = s;

      // 本地图片经自定义 local-img 协议加载真实 PNG 字节
      const localImg = await waitFor(() => document.querySelector('.ProseMirror img.md-inline-image'), 10000, 'local img node');
      await waitFor(() => localImg.complete, 10000, 'local img complete');
      s.localImage = {
        src: localImg.getAttribute('src'),
        complete: localImg.complete,
        naturalWidth: localImg.naturalWidth,
        naturalHeight: localImg.naturalHeight,
        loadedFromProtocol: localImg.naturalWidth > 0,
      };

      // 远程图片默认不发起网络请求
      s.remoteImage = {
        placeholderPresent: document.querySelectorAll('.md-remote-image-card').length > 0,
        loadedRemoteImgTags: document.querySelectorAll('.ProseMirror img[src^="https://"], .ProseMirror img[src^="http://"]').length,
        networkRequestsForRemoteHost: performance.getEntriesByType('resource').filter((e) => e.name.includes('images.example')).length,
      };

      // 直接调用 Rust IPC 命令读取同一文件核对指纹
      const raw = await window.__TAURI_INTERNALS__.invoke('cmd_read_markdown_file', { path });
      s.directIpcRead = {
        fingerprintMatches: raw.fingerprint.sha256 === app.getSession().fingerprint.sha256,
        textLength: raw.text.length,
        bom: raw.bom,
      };

      // KaTeX / Mermaid 按需加载渲染
      await waitFor(() => document.querySelector('.md-math-inline .katex'), 20000, 'katex rendered');
      s.katexRendered = true;
      await waitFor(() => document.querySelector('.mermaid-svg-holder svg'), 30000, 'mermaid rendered');
      s.mermaidSvgRendered = true;

      // 真实编辑并保存（走 Rust 原子写入）
      const view = app.getVisualEditor().getEditorView();
      const insertPos = Math.max(1, view.state.doc.content.size - 1);
      view.dispatch(view.state.tr.insertText('【WKWebView冒烟新增】', insertPos));
      await sleep(250);
      s.dirtyAfterEdit = app.getSession().isDirty;
      const saveOk = await app.saveInteractive();
      await sleep(150);
      s.saveInteractive = {
        returned: saveOk,
        dirtyAfterSave: app.getSession().isDirty,
        dirtyDotHidden: document.querySelector('.doc-dirty-dot').hidden,
        statusText: document.querySelector('.status-save-state').textContent,
      };

      // 切换源码模式再切回（动态加载 CodeMirror 6）
      const toSource = await app.toggleMode();
      await sleep(200);
      s.sourceSwitch = {
        toSourceReturned: toSource,
        cmEditorPresent: Boolean(document.querySelector('.cm-editor')),
        sourceContainsNewText: document.querySelector('.cm-content')?.textContent?.includes('【WKWebView冒烟新增】') || false,
      };
      await app.toggleMode();
      await sleep(200);
      s.backToVisualContainsText = app.getVisualEditor().getEditorView().state.doc.textContent.includes('【WKWebView冒烟新增】');

      // 制造一次“本地未保存修改 + 磁盘外部修改”的并发冲突场景
      const view2 = app.getVisualEditor().getEditorView();
      view2.dispatch(view2.state.tr.insertText('【冲突前的本地未保存修改】', Math.max(1, view2.state.doc.content.size - 1)));
      await sleep(300);
      app.getSession().setText(app.getVisualEditor().getMarkdown());
      s.localDirtyBeforeExternal = app.getSession().isDirty;

      // 准备外部冲突阶段
      s.themeBeforeMenu = document.documentElement.dataset.theme;
      s.stage = 'need-external-write';
      await new Promise((resolve) => { window.__resumeSmoke = resolve; });
      await sleep(300);

      // 验证原生菜单事件通道 menu-action 已切换主题
      s.themeAfterMenuEvent = document.documentElement.dataset.theme;
      s.themeChangedByMenuActionEvent = s.themeAfterMenuEvent !== s.themeBeforeMenu;

      // 触发外部检查并确认冲突横幅出现
      await app.checkExternalChange(true);
      await sleep(200);
      s.conflict = {
        bannerShown: Boolean(document.querySelector('.md-banner-warn')),
        sessionConflicted: app.getSession().conflicted,
        statusText: document.querySelector('.status-save-state').textContent,
      };

      // 直接通过 Tauri IPC 尝试以旧 expected 指纹写入（非 force）：Rust 必须拒绝并返回 conflict，磁盘仍保持外部文本
      const beforeFingerprint = app.getSession().fingerprint;
      try {
        await window.__TAURI_INTERNALS__.invoke('cmd_write_markdown_file', {
          path, text: 'MALICIOUS_SILENT_OVERWRITE_SHOULD_FAIL', bom: false, eol: 'lf', preferredEol: 'lf',
          expected: beforeFingerprint, force: false
        });
        s.conflict.rustRejectedUnforcedStaleWrite = false;
      } catch (err) {
        s.conflict.rustRejectedUnforcedStaleWrite = Boolean(err && err.kind === 'conflict');
      }

      // 点击“确认覆盖”按钮（真实 DOM 按钮点击）
      const btn = Array.from(document.querySelectorAll('.md-banner-warn button')).find((b) => b.textContent.includes('确认覆盖'));
      s.conflict.hasOverwriteButton = Boolean(btn);
      if (btn) btn.click();
      await waitFor(() => !document.querySelector('.md-banner-warn'), 15000, 'conflict banner cleared');
      await sleep(200);
      s.conflict.resolved = !document.querySelector('.md-banner-warn');
      s.conflict.dirtyAfterResolve = app.getSession().isDirty;

      s.stage = 'done';
      window.__smokeState = s;
    } catch (err) {
      window.__smokeState = {
        stage: 'failed',
        error: err && err.stack ? String(err.stack) : String(err),
        partial: window.__smokeState,
      };
    }
  })();
  return 'started';
})()
"#;

        if let Err(e) = window.eval(bootstrap_js) {
            write_report_and_exit(&app_handle, &out_path, &json!({ "fatal": format!("无法注入冒烟脚本：{e}") }), 1);
            return;
        }

        let mut external_written = false;
        let mut external_menu_theme_before: Option<String> = None;
        loop {
            if Instant::now() > deadline {
                let state = eval_json(&window, "window.__smokeState || null").unwrap_or(Value::Null);
                write_report_and_exit(
                    &app_handle,
                    &out_path,
                    &json!({ "fatal": "冒烟测试总超时", "lastState": state }),
                    1,
                );
                return;
            }
            thread::sleep(Duration::from_millis(300));
            let state = match eval_json(&window, "window.__smokeState || null") {
                Ok(v) => v,
                Err(_) => continue, // 页面导航/重载瞬时可能拿不到值，下轮重试
            };
            if state.is_null() {
                // 页面尚未注入或开发态 HMR 重载后重新注入冒烟脚本
                let _ = window.eval(bootstrap_js);
                continue;
            }
            let stage = state.get("stage").and_then(Value::as_str).unwrap_or("").to_string();

            if stage == "need-external-write" && !external_written {
                // 在真实磁盘上制造外部程序并发写入
                if let Some(path) = state
                    .pointer("/initial/path")
                    .and_then(Value::as_str)
                    .map(PathBuf::from)
                {
                    match fs::write(&path, b"# external conflict\nEXTERNAL_CONTENT_SHOULD_NOT_SURVIVE_AFTER_CONFIRM\n") {
                        Ok(()) => {
                            external_written = true;
                            if let Ok(raw) = eval_sync(&window, "document.documentElement.dataset.theme", Duration::from_secs(5)) {
                                external_menu_theme_before = Some(raw);
                            }
                            let _ = app_handle.emit("menu-action", "toggleTheme");
                            let _ = window.eval("window.__resumeSmoke && window.__resumeSmoke()");
                        }
                        Err(e) => {
                            write_report_and_exit(&app_handle, &out_path, &json!({ "fatal": format!("写入外部冲突文件失败：{e}") }), 1);
                            return;
                        }
                    }
                }
            } else if stage == "done" || stage == "failed" {
                let js_state = eval_json(&window, "window.__smokeState").unwrap_or_else(|_| state.clone());
                let disk_after = state
                    .pointer("/initial/path")
                    .and_then(Value::as_str)
                    .and_then(|p| fs::read_to_string(p).ok());
                let initial_disk_before = js_state.pointer("/initial/path").and_then(Value::as_str);
                let report = json!({
                    "stage": stage,
                    "js": js_state,
                    "rust": {
                        "externalWritePerformed": external_written,
                        "diskAfterResolveContainsLocalEdit": disk_after.as_deref().map(|t| t.contains("【WKWebView冒烟新增】")).unwrap_or(false),
                        "diskAfterResolveHasNoExternalText": disk_after.as_deref().map(|t| !t.contains("EXTERNAL_CONTENT_SHOULD_NOT_SURVIVE_AFTER_CONFIRM")).unwrap_or(false),
                        "diskAfterResolveLen": disk_after.as_ref().map(|t| t.len()),
                        "initialPath": initial_disk_before,
                    },
                    "meta": {
                        "themeRawBeforeMenuEmit": external_menu_theme_before,
                    }
                });
                let native_title = window.title().unwrap_or_default();
                let pass = stage == "done"
                    && js_state.pointer("/localImage/loadedFromProtocol").and_then(Value::as_bool).unwrap_or(false)
                    && js_state.pointer("/katexRendered").and_then(Value::as_bool).unwrap_or(false)
                    && js_state.pointer("/mermaidSvgRendered").and_then(Value::as_bool).unwrap_or(false)
                    && js_state.pointer("/saveInteractive/returned").and_then(Value::as_bool).unwrap_or(false)
                    && js_state.pointer("/themeChangedByMenuActionEvent").and_then(Value::as_bool).unwrap_or(false)
                    && js_state.pointer("/localDirtyBeforeExternal").and_then(Value::as_bool).unwrap_or(false)
                    && js_state.pointer("/conflict/bannerShown").and_then(Value::as_bool).unwrap_or(false)
                    && js_state.pointer("/conflict/rustRejectedUnforcedStaleWrite").and_then(Value::as_bool).unwrap_or(false)
                    && js_state.pointer("/conflict/resolved").and_then(Value::as_bool).unwrap_or(false)
                    && report.pointer("/rust/diskAfterResolveContainsLocalEdit").and_then(Value::as_bool).unwrap_or(false)
                    && report.pointer("/rust/diskAfterResolveHasNoExternalText").and_then(Value::as_bool).unwrap_or(false);
                let mut report_with_meta = report;
                report_with_meta["pass"] = json!(pass);
                report_with_meta["nativeWindowTitle"] = json!(native_title);
                report_with_meta["nativeTitleHasFileName"] = json!(native_title.contains("外部 冒烟文档.md"));
                write_report_and_exit(&app_handle, &out_path, &report_with_meta, if pass { 0 } else { 2 });
                return;
            }
        }
    });
}
