use std::path::PathBuf;
use std::sync::Arc;

use nyatat_core::error::AppError;
use nyatat_core::integrations::{
    detect_basic_memory_dir, import_basic_memory_dir, inspect_antigravity_mcp,
    setup_antigravity_mcp, BasicMemoryImportResult, McpIntegrationStatus,
};
use tauri::{Emitter, Manager};

use crate::commands::workspace::get_workspace_tree_impl;
use crate::state::{ensure_main_window, run_blocking, AppState};

fn default_home_dir(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .home_dir()
        .ok()
        .or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from))
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .unwrap_or_else(std::env::temp_dir)
}

fn resolve_nyatat_cli_binary(home_dir: &std::path::Path) -> PathBuf {
    let bin_name = if cfg!(windows) {
        "nyatat-cli.exe"
    } else {
        "nyatat-cli"
    };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sidecar = dir.join(bin_name);
            if sidecar.is_file() {
                return sidecar;
            }
        }
    }
    let local_bin = home_dir.join(".local").join("bin").join(bin_name);
    if local_bin.is_file() {
        return local_bin;
    }
    PathBuf::from(bin_name)
}

#[tauri::command]
pub async fn get_mcp_integration_status(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
) -> Result<McpIntegrationStatus, AppError> {
    ensure_main_window(&window)?;
    let home_dir = default_home_dir(&app);
    run_blocking(move || Ok(inspect_antigravity_mcp(&home_dir))).await
}

#[tauri::command]
pub async fn connect_antigravity_mcp(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    use_active_workspace: bool,
    install_rule: bool,
) -> Result<McpIntegrationStatus, AppError> {
    ensure_main_window(&window)?;
    let home_dir = default_home_dir(&app);
    let binary_path = resolve_nyatat_cli_binary(&home_dir);
    let workspace_path = if use_active_workspace {
        Some(state.active_workspace()?.root.clone())
    } else {
        None
    };

    run_blocking(move || {
        setup_antigravity_mcp(
            &home_dir,
            &binary_path,
            workspace_path.as_deref(),
            install_rule,
        )
    })
    .await
}

#[tauri::command]
pub async fn import_basic_memory(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    source_path: Option<String>,
    target_folder: String,
    overwrite: bool,
) -> Result<BasicMemoryImportResult, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    let home_dir = default_home_dir(&app);

    let source_dir = match source_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        Some(s) => PathBuf::from(s),
        None => detect_basic_memory_dir(&home_dir).ok_or_else(|| {
            AppError::NotFound("Basic Memory directory not found on this machine.".to_string())
        })?,
    };

    let ws_import = Arc::clone(&ws);
    let res = run_blocking(move || {
        import_basic_memory_dir(
            &source_dir,
            &ws_import.root,
            &ws_import.db,
            &target_folder,
            overwrite,
        )
    })
    .await?;

    let ws_tree = Arc::clone(&ws);
    if let Ok(tree) = run_blocking(move || get_workspace_tree_impl(&ws_tree)).await {
        let _ = app.emit("nyatat://tree-updated", tree);
    }

    Ok(res)
}
