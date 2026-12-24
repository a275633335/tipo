//! 可选性能测量探针：仅在编译时开启 `--features perf-probe` 且设置 MD_PERF_JSON 环境变量时运行。
//! 默认构建不包含本模块。探针通过本机回环 127.0.0.1 临时端口的 Image GET 把页面 JSON 传回 Rust
//! （不依赖 evaluateJavaScript 回调或 Tauri IPC 权限注入，符合 CSP img-src http: 规则）。

use crate::protocol::percent_decode;
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewWindow};

struct ProbeConfig {
    out_path: PathBuf,
    should_exit: bool,
}

static CONFIG: OnceLock<ProbeConfig> = OnceLock::new();
static WRITE_MUTEX: Mutex<()> = Mutex::new(());

fn write_atomic(target: &PathBuf, text: &str) {
    let tmp = target.with_extension("json.partial");
    if fs::write(&tmp, text).is_ok() {
        let _ = fs::rename(&tmp, target);
    }
}

fn rss_kb_of(pid: u32) -> Option<u64> {
    let out = Command::new("ps").args(["-o", "rss=", "-p", &pid.to_string()]).output().ok()?;
    String::from_utf8_lossy(&out.stdout).trim().parse::<u64>().ok()
}

fn append_log(path: &PathBuf, line: &str) {
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{line}");
    }
}

fn handle_http(mut stream: TcpStream, app: &AppHandle, log_path: &PathBuf) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let mut buf = vec![0u8; 65536];
    let mut total = 0;
    let first_line = loop {
        if total >= buf.len() {
            break None;
        }
        match stream.read(&mut buf[total..]) {
            Ok(0) => break None,
            Ok(n) => {
                total += n;
                if let Some(pos) = find_subslice(&buf[..total], b"\r\n") {
                    break Some(String::from_utf8_lossy(&buf[..pos]).to_string());
                }
            }
            Err(_) => break None,
        }
    };

    let mut is_report = false;
    if let Some(line) = first_line {
        let target = line.split_whitespace().nth(1).unwrap_or("");
        if let Some(rest) = target.strip_prefix("/report?d=") {
            is_report = true;
            let decoded = String::from_utf8_lossy(&percent_decode(rest.split('&').next().unwrap_or(rest))).to_string();
            if let Some(cfg) = CONFIG.get() {
                let _guard = WRITE_MUTEX.lock().ok();
                if !cfg.out_path.exists() {
                    if let Ok(mut v) = serde_json::from_str::<Value>(&decoded) {
                        if let Some(obj) = v.as_object_mut() {
                            obj.insert("mainProcessRssKbMeasured".into(), json!(rss_kb_of(std::process::id())));
                        }
                        write_atomic(&cfg.out_path, &serde_json::to_string_pretty(&v).unwrap_or_default());
                    } else {
                        append_log(log_path, &format!("BAD_JSON len={} head={}", decoded.len(), decoded.chars().take(200).collect::<String>()));
                    }
                }
            }
        } else {
            let msg = target.split("m=").nth(1).unwrap_or(target);
            let decoded = String::from_utf8_lossy(&percent_decode(msg.split('&').next().unwrap_or(msg))).to_string();
            append_log(log_path, &decoded);
        }
    }

    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: image/gif\r\nContent-Length: 2\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\n\r\nOK");
    let _ = stream.flush();

    if is_report {
        if let Some(cfg) = CONFIG.get() {
            if cfg.out_path.exists() && cfg.should_exit {
                let handle = app.clone();
                thread::spawn(move || {
                    thread::sleep(Duration::from_millis(120));
                    handle.exit(0);
                });
            }
        }
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

pub fn maybe_start(app: &AppHandle) {
    let Ok(json_path_str) = std::env::var("MD_PERF_JSON") else {
        return;
    };
    let mode = std::env::var("MD_PERF_MODE").unwrap_or_else(|_| "startup".into());
    let should_exit = std::env::var("MD_PERF_EXIT").unwrap_or_else(|_| "1".into()) != "0";
    let out_path = PathBuf::from(json_path_str);
    let log_path = out_path.with_extension("heartbeat.log");
    let _ = fs::remove_file(&log_path);

    let listener = match TcpListener::bind("127.0.0.1:0") {
        Ok(l) => l,
        Err(_) => return,
    };
    let port = match listener.local_addr() {
        Ok(a) => a.port(),
        Err(_) => return,
    };

    let _ = CONFIG.set(ProbeConfig { out_path: out_path.clone(), should_exit });

    let http_app = app.clone();
    let http_log = log_path.clone();
    thread::spawn(move || {
        for incoming in listener.incoming() {
            if let Ok(stream) = incoming {
                let a = http_app.clone();
                let lp = http_log.clone();
                thread::spawn(move || handle_http(stream, &a, &lp));
            }
        }
    });

    let app_handle = app.clone();

    thread::spawn(move || {
        let window: WebviewWindow = loop {
            if let Some(w) = app_handle.get_webview_window("main") {
                break w;
            }
            thread::sleep(Duration::from_millis(20));
        };

        let script = if mode == "startup" {
            startup_script(port, !std::env::var("MD_PERF_EXPECT_FILE").unwrap_or_default().is_empty())
        } else {
            bench_script(port)
        };

        let deadline = Instant::now() + Duration::from_secs(90);
        let mut last_inject = Instant::now() - Duration::from_secs(5);
        loop {
            if out_path.exists() {
                return;
            }
            if Instant::now() > deadline {
                write_atomic(&out_path, "{\"fatal\":\"perf probe timeout\"}");
                if should_exit {
                    app_handle.exit(4);
                }
                return;
            }
            if last_inject.elapsed() >= Duration::from_millis(500) {
                let _ = window.eval(script.clone());
                last_inject = Instant::now();
            }
            thread::sleep(Duration::from_millis(15));
        }
    });
}

fn startup_script(port: u16, wait_file: bool) -> String {
    let wait_file_js = if wait_file { "true" } else { "false" };
    format!(
        r#"
(() => {{
  const PORT = {port};
  const WAIT_TARGET_FILE = {wait_file_js};
  const beat = (m) => {{
    const im = new Image();
    im.src = 'http://127.0.0.1:' + PORT + '/heartbeat?m=' + encodeURIComponent(String(m).slice(0, 300));
    (window.__perfImgs = window.__perfImgs || []).push(im);
  }};
  beat('poller-installed href=' + location.href + ' hasTauri=' + Boolean(window.__TAURI_INTERNALS__) + ' readyState=' + document.readyState);
  if (window.__mdPerfStartupPoller) return;
  window.__mdPerfStartupPoller = true;
  const iv = setInterval(async () => {{
    try {{
      const targetOpen = window.__markdownEditorApp && window.__markdownEditorApp.getSession().path && window.__markdownEditorApp.getVisualEditor();
      if (WAIT_TARGET_FILE && targetOpen && !window.__fileEditableCapturedMs) {{
        window.__fileEditableCapturedMs = performance.now();
      }}
      const editableCaptured = window.__mdStartupReadyMs > 0 && Boolean(window.__fileEditableCapturedMs);
      const condition = window.__mdStartupReadyMs > 0 && (!WAIT_TARGET_FILE || (editableCaptured && window.__mdLastSafetyAuditMs > 0));
      if (condition) {{
        clearInterval(iv);
        const openDomMs = window.__fileEditableCapturedMs || performance.now();
        beat('startup-ready-ms=' + window.__mdStartupReadyMs + ' targetOpenDomMs=' + (WAIT_TARGET_FILE ? openDomMs : 'n/a'));
        const obj = {{ kind: 'startup', domNavigationToEditableMs: window.__mdStartupReadyMs }};
        if (WAIT_TARGET_FILE) {{
          obj.domNavigationToTargetFileOpenMs = openDomMs;
          obj.openedSessionPath = window.__markdownEditorApp.getSession().path;
          obj.safetyAuditDurationMs = window.__mdLastSafetyAuditMs;
        }}
        const im = new Image();
        im.src = 'http://127.0.0.1:' + PORT + '/report?d=' + encodeURIComponent(JSON.stringify(obj));
        (window.__perfImgs = window.__perfImgs || []).push(im);
      }}
    }} catch (e) {{ beat('poll-err=' + String(e)); }}
  }}, 5);
}})()
"#
    )
}

fn bench_script(port: u16) -> String {
    let p100k = serde_json::to_string(&std::env::var("MD_PERF_100K").unwrap_or_default()).unwrap();
    let p1m = serde_json::to_string(&std::env::var("MD_PERF_1M").unwrap_or_default()).unwrap();
    format!(
        r#"
(() => {{
  const PORT = {port};
  const sendReport = (obj) => new Promise((resolve) => {{
    const im = new Image();
    im.onload = () => resolve(true);
    im.onerror = () => resolve(false);
    im.src = 'http://127.0.0.1:' + PORT + '/report?d=' + encodeURIComponent(JSON.stringify(obj));
    (window.__perfImgs = window.__perfImgs || []).push(im);
    setTimeout(() => resolve(true), 3000);
  }});
  if (window.__benchScriptInstalled) return;
  window.__benchScriptInstalled = true;
  const beat = (m) => {{
    const im = new Image();
    im.src = 'http://127.0.0.1:' + PORT + '/heartbeat?m=' + encodeURIComponent(String(m));
    (window.__perfImgs = window.__perfImgs || []).push(im);
  }};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
  const percentile = (arr, p) => {{
    if (!arr.length) return null;
    const s = [...arr].sort((a, b) => a - b);
    const idx = (s.length - 1) * p;
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return s[lo] + (s[hi] - s[lo]) * (idx - lo);
  }};

  const iv = setInterval(async () => {{
    if (!(window.__markdownEditorApp && window.__mdStartupReadyMs > 0)) return;
    clearInterval(iv);
    beat('bench-start');
    const out = {{ kind: 'bench', stage: 'running' }};
    try {{
      const app = window.__markdownEditorApp;
      await sleep(300);

      const t1000 = performance.now();
      const ok100 = await app.openFilePath({p100k}, true);
      await raf2();
      out.open100k = {{
        path: {p100k},
        returned: ok100,
        openAndEditableMs: performance.now() - t1000,
        outlineItemCount: document.querySelectorAll('.outline-item').length,
        domNodeCount: document.querySelectorAll('.ProseMirror *').length,
      }};
      beat('bench-after-100k-open=' + out.open100k.openAndEditableMs);

      app.getVisualEditor().focus();
      const view = app.getVisualEditor().getEditorView();
      const trTimes = [];
      const paintTimes = [];
      for (let i = 0; i < 100; i++) {{
        const pos = Math.max(1, view.state.doc.content.size - 1);
        const t0 = performance.now();
        view.dispatch(view.state.tr.insertText('字', pos));
        const t1 = performance.now();
        await raf2();
        const t2 = performance.now();
        trTimes.push(t1 - t0);
        paintTimes.push(t2 - t0);
      }}
      out.input100k = {{
        samples: 100,
        method: 'view.dispatch(insertText) 起算至随后双 requestAnimationFrame 回调返回',
        dispatchOnlyP50Ms: percentile(trTimes, 0.5),
        dispatchOnlyP95Ms: percentile(trTimes, 0.95),
        inputToPaintP50Ms: percentile(paintTimes, 0.5),
        inputToPaintP95Ms: percentile(paintTimes, 0.95),
        inputToPaintMaxMs: Math.max(...paintTimes),
      }};

      let headingPos = null;
      view.state.doc.descendants((node, pos) => {{
        if (headingPos !== null) return false;
        if (node.type.name === 'heading') {{ headingPos = pos; return false; }}
        return true;
      }});
      const outlineTimes = [];
      if (headingPos !== null) {{
        for (let i = 0; i < 20; i++) {{
          const done = new Promise((resolve) => {{
            const list = document.querySelector('.outline-list');
            const obs = new MutationObserver(() => {{ obs.disconnect(); resolve(performance.now()); }});
            obs.observe(list, {{ childList: true, subtree: true, characterData: true }});
          }});
          const t0 = performance.now();
          view.dispatch(view.state.tr.insertText('标', headingPos + 1 + i));
          const tDone = await done;
          outlineTimes.push(tDone - t0);
          await sleep(30);
        }}
      }}
      out.outlineUpdate = {{
        samples: outlineTimes.length,
        debounceConfiguredMs: 80,
        p50Ms: percentile(outlineTimes, 0.5),
        p95Ms: percentile(outlineTimes, 0.95),
        maxMs: outlineTimes.length ? Math.max(...outlineTimes) : null,
      }};

      const t1m0 = performance.now();
      const ok1m = await app.openFilePath({p1m}, true);
      await raf2();
      const open1mMs = performance.now() - t1m0;
      const view1m = app.getVisualEditor().getEditorView();
      const tp0 = performance.now();
      view1m.dispatch(view1m.state.tr.insertText('末', Math.max(1, view1m.state.doc.content.size - 1)));
      await raf2();
      const typeAfter1mMs = performance.now() - tp0;
      out.open1m = {{
        returned: ok1m,
        openAndEditableMs: open1mMs,
        firstInputAfterOpenToPaintMs: typeAfter1mMs,
        domNodeCount: document.querySelectorAll('.ProseMirror *').length,
        modeAfterOpen: app.getSession().mode,
      }};

      out.stage = 'done';
      await sendReport(out);
    }} catch (err) {{
      out.stage = 'failed';
      out.error = err && err.stack ? String(err.stack) : String(err);
      await sendReport(out);
    }}
  }}, 10);
}})()
"#
    )
}
