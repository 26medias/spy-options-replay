use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_shell::process::CommandEvent;
use tauri_plugin_shell::ShellExt;

/// Consecutive failures *before reaching readiness*. A child that ran healthily
/// and later exited resets this — otherwise the 4th respawn of a long session,
/// days apart, would permanently stop supervision.
const MAX_CONSECUTIVE_FAILURES: u32 = 3;

#[derive(Default)]
pub struct SidecarState {
    pub base: Mutex<Option<String>>,
    pub error: Mutex<Option<String>>,
    pub shutting_down: AtomicBool,
}

#[derive(Clone, Serialize)]
struct ReadyPayload {
    base: String,
}

#[derive(Clone, Serialize)]
struct FailedPayload {
    reason: String,
}

#[derive(Serialize)]
pub struct SidecarStatus {
    base: Option<String>,
    error: Option<String>,
}

/// Seeds the webview at boot with whatever already happened, so an event fired
/// before `listen()` registered is not lost.
#[tauri::command]
pub fn sidecar_status(state: State<SidecarState>) -> SidecarStatus {
    SidecarStatus {
        base: state.base.lock().expect("sidecar mutex poisoned").clone(),
        error: state.error.lock().expect("sidecar mutex poisoned").clone(),
    }
}

/// Reads MASSIVE_API_KEY from <app-config-dir>/env (dotenv-style KEY=VALUE).
/// The key is never written to the webview or the database.
fn read_api_key(app: &AppHandle) -> Option<String> {
    let dir = app.path().app_config_dir().ok()?;
    let text = std::fs::read_to_string(dir.join("env")).ok()?;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            if k.trim() == "MASSIVE_API_KEY" {
                return Some(v.trim().trim_matches('"').to_string());
            }
        }
    }
    None
}

fn set_error(app: &AppHandle, event: &str, reason: String) {
    *app.state::<SidecarState>()
        .error
        .lock()
        .expect("sidecar mutex poisoned") = Some(reason.clone());
    let _ = app.emit(event, FailedPayload { reason });
}

pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut failures: u32 = 0;
        loop {
            // stop() sets this; without the check, killing the child during
            // teardown looks like a crash and we spawn a fresh orphan that only
            // the 2s parent heartbeat reaps.
            if app.state::<SidecarState>().shutting_down.load(Ordering::SeqCst) {
                return;
            }

            match spawn_once(&app).await {
                // Child reached readiness at least once, then exited. Not a
                // failure of the supervisor — reset and respawn immediately.
                Ok(true) => failures = 0,
                // Never reached readiness, or failed to spawn at all.
                Ok(false) | Err(_) => failures += 1,
            }

            if app.state::<SidecarState>().shutting_down.load(Ordering::SeqCst) {
                return;
            }
            if failures > MAX_CONSECUTIVE_FAILURES {
                set_error(
                    &app,
                    "sidecar-failed",
                    "market data unavailable — the API process failed to start".into(),
                );
                return;
            }

            // Exponential backoff on consecutive failures: 200/400/800ms.
            let ms = 200u64 << failures.min(3);
            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
        }
    });
}

/// `Ok(true)`  — the child reached readiness (printed its port) before exiting.
/// `Ok(false)` — the child exited without ever becoming ready.
/// `Err(_)`    — could not spawn at all.
async fn spawn_once(app: &AppHandle) -> Result<bool, String> {
    let key = match read_api_key(app) {
        Some(k) => k,
        None => {
            // A distinct event: this must NOT feed the base-URL state machine,
            // or a subsequent sidecar-ready would clear the banner. And we do
            // not spawn — a keyless sidecar 500s on every route instead.
            set_error(
                app,
                "sidecar-no-key",
                format!(
                    "MASSIVE_API_KEY missing. Create {}/env containing MASSIVE_API_KEY=… then relaunch.",
                    app.path()
                        .app_config_dir()
                        .map(|p| p.display().to_string())
                        .unwrap_or_else(|_| "<config dir>".into())
                ),
            );
            return Err("no api key".into());
        }
    };

    let cmd = app
        .shell()
        .sidecar("findata-node")
        .map_err(|e| format!("sidecar binary not found: {e}"))?;

    // Debug spawns the tsc output directly for a fast inner loop; release runs
    // the bundled resource. Both use the same PORT=0 + stdout handshake.
    // CARGO_MANIFEST_DIR is compile-time exact; current_dir() would depend on
    // how cargo was invoked.
    let script = if cfg!(debug_assertions) {
        concat!(env!("CARGO_MANIFEST_DIR"), "/../backend/dist/index.js").to_string()
    } else {
        app.path()
            .resolve("resources/api.mjs", tauri::path::BaseDirectory::Resource)
            .map_err(|e| format!("api.mjs not bundled: {e}"))?
            .to_string_lossy()
            .to_string()
    };

    // tauri-plugin-shell's Command has no singular `env(k, v)` — only
    // `envs(HashMap)`, which merges into the inherited environment.
    let mut vars = HashMap::new();
    vars.insert("PORT".to_string(), "0".to_string());
    vars.insert("FINDATA_PARENT_PID".to_string(), std::process::id().to_string());
    vars.insert("MASSIVE_API_KEY".to_string(), key);

    let (mut rx, child) = cmd
        .args([script])
        .envs(vars)
        .spawn()
        .map_err(|e| format!("spawn failed: {e}"))?;
    app.manage_child(child);

    let mut became_ready = false;

    // The receiver MUST be drained even if events are only logged: an undrained
    // channel fills the ~64KB pipe buffer and the sidecar blocks on its next
    // stdout write, presenting as a mid-request hang.
    while let Some(event) = rx.recv().await {
        match event {
            CommandEvent::Stdout(bytes) => {
                let line = String::from_utf8_lossy(&bytes);
                for l in line.lines() {
                    if let Some(port) = l.trim().strip_prefix("FINDATA_PORT=") {
                        let base = format!("http://127.0.0.1:{}", port.trim());
                        let state = app.state::<SidecarState>();
                        *state.base.lock().expect("sidecar mutex poisoned") = Some(base.clone());
                        *state.error.lock().expect("sidecar mutex poisoned") = None;
                        became_ready = true;
                        // Receiving this line is the readiness proof: the
                        // listener is already accepting connections.
                        let _ = app.emit("sidecar-ready", ReadyPayload { base });
                    } else {
                        println!("[sidecar] {l}");
                    }
                }
            }
            CommandEvent::Stderr(bytes) => {
                eprintln!("[sidecar] {}", String::from_utf8_lossy(&bytes).trim_end());
            }
            CommandEvent::Terminated(payload) => {
                *app.state::<SidecarState>()
                    .base
                    .lock()
                    .expect("sidecar mutex poisoned") = None;
                eprintln!("[sidecar] terminated: {:?}", payload.code);
                return Ok(became_ready);
            }
            _ => {}
        }
    }
    Ok(became_ready)
}

use tauri_plugin_shell::process::CommandChild;

pub struct ChildHandle(pub Mutex<Option<CommandChild>>);

impl Default for ChildHandle {
    fn default() -> Self {
        Self(Mutex::new(None))
    }
}

trait ManageChild {
    fn manage_child(&self, child: CommandChild);
}

impl ManageChild for AppHandle {
    fn manage_child(&self, child: CommandChild) {
        let slot = self.state::<ChildHandle>();
        let mut guard = slot.0.lock().expect("child mutex poisoned");
        if let Some(old) = guard.take() {
            let _ = old.kill();
        }
        *guard = Some(child);
    }
}

/// Called on window close and app exit. Sets `shutting_down` FIRST so the
/// supervisor does not read the kill as a crash and respawn an orphan mid-teardown.
/// The Node side also self-terminates via
/// FINDATA_PARENT_PID, which covers SIGKILL of the shell — this covers the
/// polite paths immediately rather than after the heartbeat's 2s poll.
pub fn stop(app: &AppHandle) {
    app.state::<SidecarState>()
        .shutting_down
        .store(true, Ordering::SeqCst);
    if let Some(child) = app
        .state::<ChildHandle>()
        .0
        .lock()
        .expect("child mutex poisoned")
        .take()
    {
        let _ = child.kill();
    }
}
