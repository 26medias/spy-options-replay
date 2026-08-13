#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod db;
mod positions;
mod sidecar;
mod tabs;
mod watchlists;

use std::sync::atomic::AtomicBool;

use tauri::{Emitter, Manager, RunEvent, WindowEvent};

/// Guards the close handshake so the veto happens exactly once.
static FLUSHING: AtomicBool = AtomicBool::new(false);

/// Called by the webview once `useTabs.flush()` has resolved.
#[tauri::command]
fn confirm_close(window: tauri::Window) {
    let _ = window.destroy();
}

fn main() {
    tauri::Builder::default()
        // Two instances would both open app.db and both hold an in-memory tab
        // list; whichever quits last would define reality, silently clobbering
        // the other's tabs.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(sidecar::SidecarState::default())
        .manage(sidecar::ChildHandle::default())
        .setup(|app| {
            // Migrations run in setup(), before the event loop starts dispatching
            // IPC — so no invoke('tabs_list') can be serviced before the DB is
            // managed. (The window itself is created during build(), earlier than
            // this; what matters is that no command can run yet.) A rejected
            // tabs_list is indistinguishable from an empty one on the frontend,
            // which would replace the user's workspace with a default tab.
            let dir = app.path().app_data_dir()?;
            let path = dir.join("app.db");
            let conn = match db::open(&path) {
                Ok(c) => c,
                Err(e) => {
                    // The spec requires a dialog naming the path: a .deb-launched
                    // app shows the user nothing if we only panic to stderr.
                    //
                    // blocking_show() dispatches the dialog through
                    // run_on_main_thread() and blocks until it is dismissed —
                    // and setup() *is* the main thread, with the event loop not
                    // running yet, so calling it here hangs forever behind a
                    // blank window. Instead: queue the dialog from a worker
                    // thread, return Ok so the loop starts and can render it,
                    // and exit once the user dismisses it. Nothing DB-backed
                    // runs in between — sidecar::start below is skipped, and
                    // every command needing Db is unreachable without it.
                    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                    let handle = app.handle().clone();
                    let message = format!("Cannot open {}\n\n{e}", path.display());
                    std::thread::spawn(move || {
                        handle
                            .dialog()
                            .message(message)
                            .kind(MessageDialogKind::Error)
                            .title("FinData — database error")
                            .blocking_show();
                        std::process::exit(1);
                    });
                    return Ok(());
                }
            };
            app.manage(db::Db(std::sync::Mutex::new(conn)));

            sidecar::start(&app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            tabs::tabs_list,
            tabs::tabs_create,
            tabs::tabs_update_state,
            tabs::tabs_close,
            tabs::app_state_get,
            tabs::app_state_set,
            watchlists::watchlists_list,
            watchlists::watchlists_create,
            watchlists::watchlists_update,
            watchlists::watchlists_delete,
            positions::positions_list,
            positions::positions_set,
            sidecar::sidecar_status,
            confirm_close,
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // The spec assigns the debounce flush to CloseRequested, not to
                // the webview's `beforeunload` — WebKitGTK destroys the webview
                // without reliably running it, and an async flush has nothing to
                // await. So: veto the close, ask the webview to flush, and let it
                // call back. The timeout is the backstop for a wedged webview.
                if !FLUSHING.swap(true, std::sync::atomic::Ordering::SeqCst) {
                    api.prevent_close();
                    let w = window.clone();
                    let _ = window.emit("flush-now", ());
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                        let _ = w.destroy();
                    });
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::ExitRequested { .. } = event {
                sidecar::stop(app);
            }
        });
}
