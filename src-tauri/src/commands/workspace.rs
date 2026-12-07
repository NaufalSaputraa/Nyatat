use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

use chrono::{Local, NaiveDate};
use nyatat_core::db::IndexDb;
use nyatat_core::error::AppError;
use nyatat_core::fs_ops::{
    read_note_raw, resolve_safe_path, scan_workspace_tree, sha256_hex,
};
use nyatat_core::models::{FileTreeNode, NoteDocument, WorkspaceInfo};
use nyatat_core::parser::parse_note_content;
use serde::{Deserialize, Serialize};
use tauri::Emitter;

use crate::commands::notes::{read_note_impl, strip_md_suffix};
use crate::state::{
    canonical_workspace_root, file_meta_ms_size, flatten_tree_files, load_workspace_config,
    run_blocking, save_workspace_config_file, workspace_config_exists, workspace_db_path,
    write_and_index_note, AppConfigResponse, AppState, WorkspaceConfig, WorkspaceState,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildIndexResult {
    pub total_pages: usize,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrateTasksResult {
    pub moved_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateInfo {
    pub name: String,
    pub rel_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexProgressPayload {
    pub processed: usize,
    pub total: usize,
    pub done: bool,
}

pub fn open_workspace_impl(
    state: &AppState,
    path: &Path,
) -> Result<(Arc<WorkspaceState>, u64, WorkspaceInfo), AppError> {
    let started = Instant::now();
    let canon_root = canonical_workspace_root(path)?;
    let db_path = workspace_db_path(&state.app_cache_root, &canon_root);
    let (db, was_recovered) = IndexDb::open_or_recover(&db_path)?;
    if was_recovered {
        tracing::warn!(
            workspace = %canon_root.display(),
            "Corrupt or mismatched index.db was quarantined and recreated"
        );
    }

    let total_pages = db.get_indexed_mtimes()?.len();
    let ws = Arc::new(WorkspaceState::new(
        canon_root.clone(),
        Arc::new(db),
        &state.app_cache_root,
    ));
    ws.is_indexing.store(true, Ordering::Release);

    let generation = state.indexing_generation.fetch_add(1, Ordering::AcqRel) + 1;
    {
        let mut guard = state
            .workspace
            .write()
            .map_err(|_| AppError::IoError("Workspace state lock poisoned".to_string()))?;
        *guard = Some(Arc::clone(&ws));
    }

    let mut app_cfg = state.load_app_config();
    app_cfg.last_workspace = Some(canon_root.to_string_lossy().into_owned());
    if workspace_config_exists(&ws) {
        let ws_cfg = load_workspace_config(&ws);
        app_cfg.minimize_to_tray = ws_cfg.minimize_to_tray;
    }
    state
        .minimize_to_tray
        .store(app_cfg.minimize_to_tray, Ordering::Relaxed);
    let _ = state.save_app_config(&app_cfg);

    let info = WorkspaceInfo {
        root_path: canon_root.to_string_lossy().into_owned(),
        name: ws.name.clone(),
        total_pages,
        is_indexing: true,
        indexed_ms: started.elapsed().as_millis() as u64,
    };

    Ok((ws, generation, info))
}

fn index_single_file(ws: &WorkspaceState, rel_path: &str, warn_label: &str) -> bool {
    let Ok(abs_path) = resolve_safe_path(&ws.root, rel_path, true) else {
        return false;
    };
    let Ok((mtime_ms, file_size)) = file_meta_ms_size(&abs_path) else {
        return false;
    };
    match read_note_raw(&abs_path) {
        Ok(raw) => {
            let hash = sha256_hex(&raw);
            let parsed = parse_note_content(rel_path, &raw);
            if let Err(err) =
                ws.db
                    .upsert_page(rel_path, mtime_ms, file_size, &hash, &parsed, true)
            {
                tracing::warn!(rel_path = %rel_path, error = %err, "Failed to upsert note during {warn_label}");
                return false;
            }
            true
        }
        Err(err) => {
            tracing::warn!(rel_path = %rel_path, error = %err, "Skipping note during {warn_label}");
            false
        }
    }
}

/// Runs an incremental `(mtime, size)` diff scan over the workspace, returning total indexed pages.
pub fn run_incremental_scan(
    ws: &WorkspaceState,
    expected_gen: u64,
    gen_counter: &AtomicU64,
    mut on_progress: impl FnMut(usize, usize, bool),
) -> Result<usize, AppError> {
    let tree = scan_workspace_tree(&ws.root)?;
    let mut disk_files = Vec::new();
    flatten_tree_files(&tree, &mut disk_files);

    let disk_set: HashSet<&str> = disk_files.iter().map(String::as_str).collect();
    let indexed = ws.db.get_indexed_mtimes()?;

    for old_rel in indexed.keys() {
        if gen_counter.load(Ordering::Acquire) != expected_gen {
            return Ok(0);
        }
        if !disk_set.contains(old_rel.as_str()) {
            ws.db.delete_page_by_rel_path(old_rel)?;
        }
    }

    let total = disk_files.len();
    if total == 0 {
        ws.is_indexing.store(false, Ordering::Release);
        if gen_counter.load(Ordering::Acquire) == expected_gen {
            on_progress(0, 0, true);
        }
        return Ok(ws.db.get_indexed_mtimes()?.len());
    }
    on_progress(0, total, false);

    for (idx, rel_path) in disk_files.iter().enumerate() {
        if gen_counter.load(Ordering::Acquire) != expected_gen {
            return Ok(0);
        }

        let unchanged = resolve_safe_path(&ws.root, rel_path, true)
            .ok()
            .and_then(|abs| file_meta_ms_size(&abs).ok())
            .is_some_and(|meta| indexed.get(rel_path) == Some(&meta));

        if !unchanged {
            index_single_file(ws, rel_path, "workspace scan");
        }

        let processed = idx + 1;
        if processed % 25 == 0 && processed < total {
            on_progress(processed, total, false);
        }
    }

    ws.is_indexing.store(false, Ordering::Release);
    if gen_counter.load(Ordering::Acquire) == expected_gen {
        on_progress(total, total, true);
    }

    Ok(ws.db.get_indexed_mtimes()?.len())
}

pub fn finish_incremental_scan_cycle(
    ws: &WorkspaceState,
    generation: u64,
    gen_counter: &AtomicU64,
    mut on_progress: impl FnMut(usize, usize, bool),
    mut on_tree_updated: impl FnMut(Vec<FileTreeNode>),
) {
    let res = run_incremental_scan(ws, generation, gen_counter, &mut on_progress);
    let is_current_gen = gen_counter.load(Ordering::Acquire) == generation;
    match res {
        Ok(_) if is_current_gen => {
            if let Ok(tree) = get_workspace_tree_impl(ws) {
                on_tree_updated(tree);
            }
        }
        Ok(_) => {}
        Err(err) => {
            ws.is_indexing.store(false, Ordering::Release);
            tracing::warn!(error = %err, "Background workspace scan failed");
            if is_current_gen {
                on_progress(0, 0, true);
            }
        }
    }
}

fn mark_pinned_nodes(nodes: &mut [FileTreeNode], pinned: &HashSet<String>) {
    for node in nodes {
        if node.is_dir {
            if let Some(children) = node.children.as_deref_mut() {
                mark_pinned_nodes(children, pinned);
            }
        } else if pinned.contains(&node.rel_path) {
            node.is_pinned = Some(true);
        }
    }
}

pub fn get_workspace_tree_impl(ws: &WorkspaceState) -> Result<Vec<FileTreeNode>, AppError> {
    let mut tree = scan_workspace_tree(&ws.root)?;
    let cfg = load_workspace_config(ws);
    if !cfg.pinned_paths.is_empty() {
        let pinned: HashSet<String> = cfg.pinned_paths.into_iter().collect();
        mark_pinned_nodes(&mut tree, &pinned);
    }
    Ok(tree)
}

pub fn rebuild_index_impl(ws: &WorkspaceState) -> Result<RebuildIndexResult, AppError> {
    let started = Instant::now();
    let existing: Vec<String> = ws.db.get_indexed_mtimes()?.into_keys().collect();
    for rel in existing {
        ws.db.delete_page_by_rel_path(&rel)?;
    }

    let tree = scan_workspace_tree(&ws.root)?;
    let mut disk_files = Vec::new();
    flatten_tree_files(&tree, &mut disk_files);

    let mut total_pages = 0usize;
    for rel_path in disk_files {
        if index_single_file(ws, &rel_path, "rebuild_index") {
            total_pages += 1;
        }
    }

    ws.is_indexing.store(false, Ordering::Release);
    Ok(RebuildIndexResult {
        total_pages,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

fn validate_iso_date(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.len() != 10 || NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").is_err() {
        return Err(AppError::InvalidPath(format!(
            "Invalid YYYY-MM-DD date: {raw}"
        )));
    }
    Ok(trimmed.to_string())
}

pub fn open_daily_note_impl(
    ws: &WorkspaceState,
    date: Option<&str>,
) -> Result<NoteDocument, AppError> {
    let date_str = match date.map(str::trim).filter(|s| !s.is_empty()) {
        Some(d) => validate_iso_date(d)?,
        None => Local::now().date_naive().format("%Y-%m-%d").to_string(),
    };
    let rel_path = format!("Daily/{date_str}.md");
    let abs_path = resolve_safe_path(&ws.root, &rel_path, false)?;

    if std::fs::symlink_metadata(&abs_path).is_err() {
        let initial = if let Ok(tpl_abs) = resolve_safe_path(&ws.root, "Templates/Daily.md", true) {
            read_note_raw(&tpl_abs)
                .map(|tpl| {
                    tpl.replace("{{date}}", &date_str)
                        .replace("{{title}}", &date_str)
                })
                .unwrap_or_else(|_| format!("# {date_str}\n\n"))
        } else {
            format!("# {date_str}\n\n")
        };
        write_and_index_note(ws, &rel_path, &abs_path, &initial, false)?;
    }

    read_note_impl(ws, &rel_path)
}

pub fn migrate_incomplete_tasks_impl(
    ws: &WorkspaceState,
    from_date: &str,
    to_date: &str,
) -> Result<MigrateTasksResult, AppError> {
    let from_valid = validate_iso_date(from_date)?;
    let to_valid = validate_iso_date(to_date)?;
    if from_valid == to_valid {
        return Ok(MigrateTasksResult { moved_count: 0 });
    }

    let from_rel = format!("Daily/{from_valid}.md");
    let from_abs = match resolve_safe_path(&ws.root, &from_rel, true) {
        Ok(p) => p,
        Err(AppError::NotFound(_)) => return Ok(MigrateTasksResult { moved_count: 0 }),
        Err(e) => return Err(e),
    };

    let from_raw = read_note_raw(&from_abs)?;
    let from_parsed = parse_note_content(&from_rel, &from_raw);
    let incomplete: Vec<String> = from_parsed
        .tasks
        .into_iter()
        .filter(|t| !t.is_done)
        .map(|t| t.raw_text)
        .collect();
    if incomplete.is_empty() {
        return Ok(MigrateTasksResult { moved_count: 0 });
    }

    let target_doc = open_daily_note_impl(ws, Some(&to_valid))?;
    let target_parsed = parse_note_content(&target_doc.rel_path, &target_doc.raw_content);
    let existing_incomplete: HashSet<String> = target_parsed
        .tasks
        .into_iter()
        .filter(|t| !t.is_done)
        .map(|t| t.raw_text)
        .collect();

    let to_append: Vec<String> = incomplete
        .into_iter()
        .filter(|raw| !existing_incomplete.contains(raw))
        .map(|raw| format!("- [ ] {raw}"))
        .collect();

    if to_append.is_empty() {
        return Ok(MigrateTasksResult { moved_count: 0 });
    }

    let moved_count = to_append.len();
    let mut updated_content = target_doc.raw_content;
    if !updated_content.is_empty() && !updated_content.ends_with('\n') {
        updated_content.push('\n');
    }
    updated_content.push_str(&to_append.join("\n"));
    updated_content.push('\n');

    let target_abs = resolve_safe_path(&ws.root, &target_doc.rel_path, true)?;
    write_and_index_note(ws, &target_doc.rel_path, &target_abs, &updated_content, false)?;

    Ok(MigrateTasksResult { moved_count })
}

pub fn get_app_config_impl(state: &AppState) -> AppConfigResponse {
    let app_cfg = state.load_app_config();
    let workspace_config = state
        .active_workspace_opt()
        .map(|ws| load_workspace_config(&ws));
    AppConfigResponse {
        last_workspace: app_cfg.last_workspace,
        minimize_to_tray: app_cfg.minimize_to_tray,
        language: app_cfg.language,
        workspace_config,
    }
}

pub fn save_workspace_config_impl(
    state: &AppState,
    config: WorkspaceConfig,
) -> Result<(), AppError> {
    let ws = state.active_workspace()?;
    save_workspace_config_file(&ws, &config)?;
    state
        .minimize_to_tray
        .store(config.minimize_to_tray, Ordering::Relaxed);

    let mut app_cfg = state.load_app_config();
    app_cfg.minimize_to_tray = config.minimize_to_tray;
    state.save_app_config(&app_cfg)?;
    Ok(())
}

pub fn list_templates_impl(ws: &WorkspaceState) -> Result<Vec<TemplateInfo>, AppError> {
    let templates_dir = ws.root.join("Templates");
    if !templates_dir.is_dir() {
        return Ok(Vec::new());
    }

    let tree = scan_workspace_tree(&ws.root)?;
    let mut files = Vec::new();
    flatten_tree_files(&tree, &mut files);

    let mut templates: Vec<TemplateInfo> = files
        .into_iter()
        .filter_map(|rel| {
            rel.strip_prefix("Templates/").map(|inner| TemplateInfo {
                name: strip_md_suffix(inner).to_string(),
                rel_path: rel.clone(),
            })
        })
        .collect();
    templates.sort_by_key(|a| a.name.to_lowercase());
    Ok(templates)
}

#[tauri::command]
pub async fn open_workspace(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<WorkspaceInfo, AppError> {
    let (ws, generation, info) = open_workspace_impl(&state, Path::new(&path))?;
    let gen_counter = Arc::clone(&state.indexing_generation);
    let ws_bg = Arc::clone(&ws);

    tokio::task::spawn_blocking(move || {
        finish_incremental_scan_cycle(
            &ws_bg,
            generation,
            &gen_counter,
            |processed, total, done| {
                let _ = app.emit(
                    "nyatat://index-progress",
                    IndexProgressPayload {
                        processed,
                        total,
                        done,
                    },
                );
            },
            |tree| {
                let _ = app.emit("nyatat://tree-updated", tree);
            },
        );
    });

    Ok(info)
}

#[tauri::command]
pub async fn get_workspace_tree(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<FileTreeNode>, AppError> {
    let ws = state.active_workspace()?;
    run_blocking(move || get_workspace_tree_impl(&ws)).await
}

#[tauri::command]
pub async fn rebuild_index(
    state: tauri::State<'_, AppState>,
) -> Result<RebuildIndexResult, AppError> {
    let ws = state.active_workspace()?;
    run_blocking(move || rebuild_index_impl(&ws)).await
}

#[tauri::command]
pub async fn open_daily_note(
    state: tauri::State<'_, AppState>,
    date: Option<String>,
) -> Result<NoteDocument, AppError> {
    let ws = state.active_workspace()?;
    run_blocking(move || open_daily_note_impl(&ws, date.as_deref())).await
}

#[tauri::command]
pub async fn migrate_incomplete_tasks(
    state: tauri::State<'_, AppState>,
    from_date: String,
    to_date: String,
) -> Result<MigrateTasksResult, AppError> {
    let ws = state.active_workspace()?;
    run_blocking(move || migrate_incomplete_tasks_impl(&ws, &from_date, &to_date)).await
}

#[tauri::command]
pub async fn get_app_config(
    state: tauri::State<'_, AppState>,
) -> Result<AppConfigResponse, AppError> {
    Ok(get_app_config_impl(&state))
}

#[tauri::command]
pub async fn save_workspace_config(
    state: tauri::State<'_, AppState>,
    config: WorkspaceConfig,
) -> Result<(), AppError> {
    save_workspace_config_impl(&state, config)
}

#[tauri::command]
pub async fn list_templates(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<TemplateInfo>, AppError> {
    let ws = state.active_workspace()?;
    run_blocking(move || list_templates_impl(&ws)).await
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    use nyatat_core::fs_ops::atomic_write_lf;

    use super::*;

    static WS_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempEnv {
        base: PathBuf,
        vault: PathBuf,
        state: AppState,
    }

    impl TempEnv {
        fn new() -> Self {
            let seq = WS_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let base = std::env::temp_dir().join(format!(
                "nyatat-ws-test-{}-{}",
                std::process::id(),
                seq
            ));
            let vault = base.join("vault");
            let cache = base.join("cache");
            let config = base.join("config");
            std::fs::create_dir_all(&vault).unwrap();
            let state = AppState::new(cache, config);
            Self { base, vault, state }
        }
    }

    impl Drop for TempEnv {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.base);
        }
    }

    #[test]
    fn test_open_workspace_and_incremental_scan() {
        let env = TempEnv::new();
        atomic_write_lf(&env.vault.join("Notes/Hello.md"), "# Hello\nWorld\n").unwrap();

        let (ws, generation, info) = open_workspace_impl(&env.state, &env.vault).unwrap();
        assert!(info.is_indexing);
        assert_eq!(info.total_pages, 0);

        let mut progress_events = Vec::new();
        let total = run_incremental_scan(
            &ws,
            generation,
            &env.state.indexing_generation,
            |processed, total, done| {
                progress_events.push((processed, total, done));
            },
        )
        .unwrap();

        assert_eq!(total, 1);
        assert!(!ws.is_indexing.load(Ordering::Acquire));
        assert_eq!(progress_events.last().copied(), Some((1, 1, true)));

        let cfg = get_app_config_impl(&env.state);
        assert_eq!(
            cfg.last_workspace.as_deref(),
            Some(ws.root.to_string_lossy().as_ref())
        );
    }

    #[test]
    fn test_open_daily_note_and_migrate_incomplete_tasks() {
        let env = TempEnv::new();
        let (ws, _, _) = open_workspace_impl(&env.state, &env.vault).unwrap();

        atomic_write_lf(
            &ws.root.join("Daily/2026-12-01.md"),
            "# 2026-12-01\n- [ ] Unfinished A\n- [x] Finished B\n- [ ] Unfinished C\n",
        )
        .unwrap();

        let moved = migrate_incomplete_tasks_impl(&ws, "2026-12-01", "2026-12-02").unwrap();
        assert_eq!(moved.moved_count, 2);

        let today = open_daily_note_impl(&ws, Some("2026-12-02")).unwrap();
        assert!(today.raw_content.contains("- [ ] Unfinished A"));
        assert!(today.raw_content.contains("- [ ] Unfinished C"));
        assert!(!today.raw_content.contains("Finished B"));

        // Re-running migration is idempotent
        let moved_again = migrate_incomplete_tasks_impl(&ws, "2026-12-01", "2026-12-02").unwrap();
        assert_eq!(moved_again.moved_count, 0);
    }

    #[test]
    fn test_rebuild_index_templates_and_workspace_config() {
        let env = TempEnv::new();
        atomic_write_lf(&env.vault.join("Templates/Meeting Notes.md"), "# {{title}}\n").unwrap();
        atomic_write_lf(&env.vault.join("Pinned.md"), "# Pinned\n").unwrap();

        let (ws, _, _) = open_workspace_impl(&env.state, &env.vault).unwrap();
        let rebuilt = rebuild_index_impl(&ws).unwrap();
        assert_eq!(rebuilt.total_pages, 2);

        let templates = list_templates_impl(&ws).unwrap();
        assert_eq!(templates.len(), 1);
        assert_eq!(templates[0].name, "Meeting Notes");
        assert_eq!(templates[0].rel_path, "Templates/Meeting Notes.md");

        let ws_cfg = WorkspaceConfig {
            theme: "dark".to_string(),
            minimize_to_tray: false,
            pinned_paths: vec!["Pinned.md".to_string()],
            ..Default::default()
        };
        save_workspace_config_impl(&env.state, ws_cfg).unwrap();

        assert!(!env.state.minimize_to_tray.load(Ordering::Relaxed));
        let app_cfg = get_app_config_impl(&env.state);
        assert!(!app_cfg.minimize_to_tray);
        assert_eq!(app_cfg.workspace_config.unwrap().theme, "dark");

        let tree = get_workspace_tree_impl(&ws).unwrap();
        let pinned_node = tree.iter().find(|n| n.rel_path == "Pinned.md").unwrap();
        assert_eq!(pinned_node.is_pinned, Some(true));
    }

    #[test]
    fn test_background_scan_failure_emits_terminal_progress() {
        let env = TempEnv::new();
        let (ws, generation, info) = open_workspace_impl(&env.state, &env.vault).unwrap();
        assert!(info.is_indexing);

        // Removing the vault directory forces scan_workspace_tree inside run_incremental_scan to fail
        std::fs::remove_dir_all(&env.vault).unwrap();

        let mut progress_events = Vec::new();
        let mut tree_updates = Vec::new();
        finish_incremental_scan_cycle(
            &ws,
            generation,
            &env.state.indexing_generation,
            |processed, total, done| {
                progress_events.push((processed, total, done));
            },
            |tree| {
                tree_updates.push(tree);
            },
        );

        assert!(!ws.is_indexing.load(Ordering::Acquire));
        assert_eq!(progress_events, vec![(0, 0, true)]);
        assert!(tree_updates.is_empty());
    }
}
