#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod db;
mod sidecar;
mod tabs;
mod watchlists;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
