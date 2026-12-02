use tauri::http::{Response, StatusCode};

/// Configures and runs the Nyatat Tauri application.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .register_uri_scheme_protocol("nyatat-asset", |_ctx, _request| {
            Response::builder()
                .status(StatusCode::NOT_FOUND)
                .body(Vec::new())
                .unwrap_or_else(|_| Response::new(Vec::new()))
        })
        .run(tauri::generate_context!())
        .expect("error while running Nyatat application");
}
