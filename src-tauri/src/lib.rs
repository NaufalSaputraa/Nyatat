pub mod ai;
pub mod commands;
pub mod quick_capture;
pub mod reminder;
pub mod state;
pub mod watcher;

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;

use nyatat_core::fs_ops::resolve_safe_path;
use tauri::http::{header, Response, StatusCode};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tracing_appender::non_blocking::WorkerGuard;
use tracing_subscriber::{fmt, EnvFilter};

use crate::commands::notes::MAX_ASSET_BYTES;
use crate::state::{AppState, WorkspaceState, MAIN_WINDOW_LABEL};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MainCloseAction {
    HideToTray,
    DestroyAppWindows,
}

/// Decides whether closing the `"main"` window hides to the system tray or destroys app windows to exit.
pub fn decide_main_close_action(minimize_to_tray: bool) -> MainCloseAction {
    if minimize_to_tray {
        MainCloseAction::HideToTray
    } else {
        MainCloseAction::DestroyAppWindows
    }
}

fn destroy_quick_capture_window(app: &AppHandle) {
    if let Some(qc) = app.get_webview_window(quick_capture::QUICK_CAPTURE_WINDOW_LABEL) {
        let _ = qc.destroy();
    }
}

/// Formats the platform-aware URL for an asset stored under `<workspace>/assets/<filename>`.
pub fn format_asset_url(filename: &str) -> String {
    let clean = filename.trim_start_matches('/');
    #[cfg(target_os = "windows")]
    {
        format!("http://nyatat-asset.localhost/{clean}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("nyatat-asset://localhost/{clean}")
    }
}

fn percent_decode_path(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn mime_type_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    match ext.as_deref() {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("bmp") => "image/bmp",
        Some("ico") => "image/x-icon",
        Some("avif") => "image/avif",
        Some("pdf") => "application/pdf",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        _ => "application/octet-stream",
    }
}

fn empty_asset_response(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("X-Content-Type-Options", "nosniff")
        .body(Vec::new())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

/// Serves a canonicalized asset strictly inside `<active_workspace>/assets/` with `nosniff`.
pub fn serve_asset_request(ws_opt: Option<Arc<WorkspaceState>>, uri_path: &str) -> Response<Vec<u8>> {
    let Some(ws) = ws_opt else {
        return empty_asset_response(StatusCode::NOT_FOUND);
    };

    let Some(decoded) = percent_decode_path(uri_path) else {
        return empty_asset_response(StatusCode::BAD_REQUEST);
    };
    let clean = decoded.trim_start_matches('/');
    if clean.is_empty() || clean.contains('\\') || clean.contains('\0') {
        return empty_asset_response(StatusCode::BAD_REQUEST);
    }

    let asset_rel = format!("assets/{clean}");
    let Ok(resolved) = resolve_safe_path(&ws.root, &asset_rel, true) else {
        return empty_asset_response(StatusCode::NOT_FOUND);
    };

    let Ok(canon_assets) = std::fs::canonicalize(ws.root.join("assets")) else {
        return empty_asset_response(StatusCode::NOT_FOUND);
    };
    let Ok(canon_target) = std::fs::canonicalize(&resolved) else {
        return empty_asset_response(StatusCode::NOT_FOUND);
    };
    if !canon_target.starts_with(&canon_assets) {
        return empty_asset_response(StatusCode::FORBIDDEN);
    }

    let Ok(meta) = std::fs::metadata(&canon_target) else {
        return empty_asset_response(StatusCode::NOT_FOUND);
    };
    if !meta.is_file() || meta.len() > MAX_ASSET_BYTES as u64 {
        return empty_asset_response(StatusCode::FORBIDDEN);
    }

    let Ok(bytes) = std::fs::read(&canon_target) else {
        return empty_asset_response(StatusCode::INTERNAL_SERVER_ERROR);
    };
    let mime = mime_type_for_path(&canon_target);

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header("X-Content-Type-Options", "nosniff")
        .body(bytes)
        .unwrap_or_else(|_| empty_asset_response(StatusCode::INTERNAL_SERVER_ERROR))
}

fn init_tracing(cache_root: &Path) -> Option<WorkerGuard> {
    let logs_dir = cache_root.join("logs");
    if std::fs::create_dir_all(&logs_dir).is_err() {
        return None;
    }
    let file_appender = tracing_appender::rolling::daily(&logs_dir, "nyatat.log");
    let (non_blocking, guard) = tracing_appender::non_blocking(file_appender);
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    if fmt()
        .with_env_filter(filter)
        .with_ansi(false)
        .with_writer(non_blocking)
        .try_init()
        .is_ok()
    {
        Some(guard)
    } else {
        None
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn setup_tray(app: &AppHandle) -> Result<(), tauri::Error> {
    let open_item = MenuItem::with_id(app, "tray_open", "Buka Nyatat", true, None::<&str>)?;
    let smart_input_item =
        MenuItem::with_id(app, "tray_smart_input", "Smart Input", true, None::<&str>)?;
    let today_item = MenuItem::with_id(app, "tray_today", "Today", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "Keluar", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[&open_item, &smart_input_item, &today_item, &quit_item],
    )?;

    let icon = match app.default_window_icon() {
        Some(img) => img.clone(),
        None => Image::from_bytes(include_bytes!("../icons/icon.png"))?,
    };

    TrayIconBuilder::new()
        .icon(icon)
        .tooltip("Nyatat")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray_open" => show_main_window(app),
            "tray_smart_input" => {
                quick_capture::open_or_focus_quick_capture(app);
            }
            "tray_today" => {
                show_main_window(app);
                let _ = app.emit("nyatat://open-today", ());
            }
            "tray_quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}

fn fallback_cache_dir() -> PathBuf {
    std::env::temp_dir().join("nyatat-cache")
}

fn fallback_config_dir() -> PathBuf {
    std::env::temp_dir().join("nyatat-config")
}

struct LogGuard(#[allow(dead_code)] std::sync::Mutex<Option<WorkerGuard>>);

/// Configures and runs the Nyatat Tauri application.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init());
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());
    }
    builder
        .setup(|app| {
            let cache_base = app
                .path()
                .cache_dir()
                .unwrap_or_else(|_| fallback_cache_dir());
            let config_base = app
                .path()
                .config_dir()
                .unwrap_or_else(|_| fallback_config_dir());

            let app_cache_root = cache_base.join("nyatat");
            let app_config_root = config_base.join("nyatat");
            let guard = init_tracing(&app_cache_root);
            tracing::info!(version = env!("CARGO_PKG_VERSION"), "Nyatat initialized");

            app.manage(LogGuard(std::sync::Mutex::new(guard)));
            app.manage(AppState::new(app_cache_root, app_config_root));
            setup_tray(app.handle())?;
            quick_capture::register_quick_capture_shortcut(app.handle());
            reminder::spawn_reminder_ticker(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == quick_capture::QUICK_CAPTURE_WINDOW_LABEL {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
                return;
            }
            if window.label() == MAIN_WINDOW_LABEL {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        let minimize = window
                            .app_handle()
                            .state::<AppState>()
                            .minimize_to_tray
                            .load(Ordering::Relaxed);
                        match decide_main_close_action(minimize) {
                            MainCloseAction::HideToTray => {
                                api.prevent_close();
                                let _ = window.hide();
                            }
                            MainCloseAction::DestroyAppWindows => {
                                destroy_quick_capture_window(window.app_handle());
                            }
                        }
                    }
                    WindowEvent::Destroyed => {
                        destroy_quick_capture_window(window.app_handle());
                    }
                    _ => {}
                }
            }
        })
        .register_uri_scheme_protocol("nyatat-asset", |ctx, request| {
            let ws_opt = ctx.app_handle().state::<AppState>().active_workspace_opt();
            serve_asset_request(ws_opt, request.uri().path())
        })
        .invoke_handler(tauri::generate_handler![
            commands::workspace::open_workspace,
            commands::workspace::get_workspace_tree,
            commands::workspace::rebuild_index,
            commands::workspace::open_daily_note,
            commands::workspace::migrate_incomplete_tasks,
            commands::workspace::get_app_config,
            commands::workspace::save_workspace_config,
            commands::workspace::list_templates,
            commands::workspace::get_health_diagnostics,
            commands::workspace::export_diagnostics_bundle,
            commands::notes::read_note,
            commands::notes::save_note,
            commands::notes::create_folder,
            commands::notes::create_note,
            commands::notes::rename_note,
            commands::notes::rename_folder,
            commands::notes::delete_note,
            commands::notes::delete_folder,
            commands::notes::save_asset,
            commands::tasks::list_folder_items,
            commands::tasks::list_all_tasks,
            commands::tasks::toggle_inline_task,
            commands::tasks::update_note_properties,
            commands::tasks::parse_smart_input,
            commands::tasks::smart_capture,
            commands::tasks::convert_to_task,
            commands::search::search_notes,
            commands::search::get_backlinks,
            commands::search::resolve_wikilink,
            commands::search::get_workspace_graph,
            commands::snapshots::list_snapshots,
            commands::snapshots::diff_snapshot,
            commands::snapshots::restore_snapshot,
            commands::snapshots::import_notion_zip,
            commands::ai::ai_get_config,
            commands::ai::ai_save_config,
            commands::ai::ai_test_connection,
            commands::ai::ai_stream_inline,
            commands::ai::ai_ask_workspace,
            commands::ai::ai_parse_smart_input,
            commands::git::git_status,
            commands::git::git_init_repo,
            commands::git::git_sync,
            commands::integrations::get_mcp_integration_status,
            commands::integrations::connect_antigravity_mcp,
            commands::integrations::import_basic_memory,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Nyatat application");
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicU64;

    use nyatat_core::db::IndexDb;
    use nyatat_core::fs_ops::atomic_write_lf;

    use super::*;
    use crate::state::canonical_workspace_root;

    static LIB_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempLibVault {
        base: PathBuf,
        ws: Arc<WorkspaceState>,
    }

    impl TempLibVault {
        fn new() -> Self {
            let seq = LIB_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let base = std::env::temp_dir().join(format!(
                "nyatat-lib-test-{}-{}",
                std::process::id(),
                seq
            ));
            let vault_dir = base.join("vault");
            let cache_dir = base.join("cache");
            let db_path = cache_dir.join("index.db");
            std::fs::create_dir_all(vault_dir.join("assets")).unwrap();
            let (db, _) = IndexDb::open_or_recover(&db_path).unwrap();
            let canon = canonical_workspace_root(&vault_dir).unwrap();
            let ws = Arc::new(WorkspaceState::new(canon, Arc::new(db), &cache_dir));
            Self { base, ws }
        }
    }

    impl Drop for TempLibVault {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.base);
        }
    }

    #[test]
    fn test_asset_url_platform_formatting() {
        let url = format_asset_url("abc.png");
        if cfg!(target_os = "windows") {
            assert_eq!(url, "http://nyatat-asset.localhost/abc.png");
        } else {
            assert_eq!(url, "nyatat-asset://localhost/abc.png");
        }
    }

    #[test]
    fn test_asset_protocol_blocks_traversal_and_sets_nosniff() {
        let vault = TempLibVault::new();
        atomic_write_lf(&vault.ws.root.join("Secret.md"), "secret note").unwrap();
        std::fs::write(vault.ws.root.join("assets/sample.png"), b"PNGDATA").unwrap();

        let ok_resp = serve_asset_request(Some(Arc::clone(&vault.ws)), "/sample.png");
        assert_eq!(ok_resp.status(), StatusCode::OK);
        assert_eq!(ok_resp.body(), b"PNGDATA");
        assert_eq!(
            ok_resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("image/png")
        );
        assert_eq!(
            ok_resp
                .headers()
                .get("X-Content-Type-Options")
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );

        let traversal = serve_asset_request(Some(Arc::clone(&vault.ws)), "/../Secret.md");
        assert_ne!(traversal.status(), StatusCode::OK);
        assert_eq!(
            traversal
                .headers()
                .get("X-Content-Type-Options")
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );

        let encoded_traversal =
            serve_asset_request(Some(Arc::clone(&vault.ws)), "/..%2FSecret.md");
        assert_ne!(encoded_traversal.status(), StatusCode::OK);
    }

    #[test]
    fn test_decide_main_close_action_handles_tray_and_exit() {
        assert_eq!(decide_main_close_action(true), MainCloseAction::HideToTray);
        assert_eq!(
            decide_main_close_action(false),
            MainCloseAction::DestroyAppWindows
        );
    }
}
