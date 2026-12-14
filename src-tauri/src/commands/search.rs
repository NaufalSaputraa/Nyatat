use nyatat_core::error::AppError;
use nyatat_core::models::{BacklinkItem, SearchHit, WorkspaceGraph};
use serde::{Deserialize, Serialize};

use crate::state::{ensure_main_window, run_blocking, AppState, WorkspaceState};

const DEFAULT_SEARCH_LIMIT: usize = 50;
const MAX_SEARCH_LIMIT: usize = 500;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedWikilink {
    pub rel_path: String,
}

pub fn search_notes_impl(
    ws: &WorkspaceState,
    query: &str,
    tag: Option<&str>,
    status: Option<&str>,
    limit: Option<usize>,
) -> Result<Vec<SearchHit>, AppError> {
    let effective_limit = limit.unwrap_or(DEFAULT_SEARCH_LIMIT).min(MAX_SEARCH_LIMIT);
    ws.db.search_notes(query, tag, status, effective_limit)
}

pub fn get_backlinks_impl(
    ws: &WorkspaceState,
    page_id: &str,
) -> Result<Vec<BacklinkItem>, AppError> {
    ws.db.get_backlinks(page_id)
}

pub fn resolve_wikilink_impl(
    ws: &WorkspaceState,
    target_raw: &str,
) -> Result<Option<ResolvedWikilink>, AppError> {
    let rel = ws.db.resolve_wikilink(target_raw)?;
    Ok(rel.map(|rel_path| ResolvedWikilink { rel_path }))
}

pub fn get_workspace_graph_impl(ws: &WorkspaceState) -> Result<WorkspaceGraph, AppError> {
    ws.db.get_workspace_graph()
}

#[tauri::command]
pub async fn search_notes(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    query: String,
    tag: Option<String>,
    status: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<SearchHit>, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || {
        search_notes_impl(&ws, &query, tag.as_deref(), status.as_deref(), limit)
    })
    .await
}

#[tauri::command]
pub async fn get_backlinks(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    page_id: String,
) -> Result<Vec<BacklinkItem>, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || get_backlinks_impl(&ws, &page_id)).await
}

#[tauri::command]
pub async fn resolve_wikilink(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    target_raw: String,
) -> Result<Option<ResolvedWikilink>, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || resolve_wikilink_impl(&ws, &target_raw)).await
}

#[tauri::command]
pub async fn get_workspace_graph(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<WorkspaceGraph, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || get_workspace_graph_impl(&ws)).await
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    use nyatat_core::db::IndexDb;
    use nyatat_core::fs_ops::atomic_write_lf;
    use nyatat_core::parser::parse_note_content;

    use super::*;
    use crate::state::{canonical_workspace_root, WorkspaceState};

    static SEARCH_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    #[test]
    fn test_search_notes_impl_filters_and_limits() {
        let seq = SEARCH_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let base = std::env::temp_dir().join(format!(
            "nyatat-search-test-{}-{}",
            std::process::id(),
            seq
        ));
        let vault = base.join("vault");
        std::fs::create_dir_all(&vault).unwrap();
        let (db, _) = IndexDb::open_or_recover(&base.join("cache/index.db")).unwrap();
        let ws = WorkspaceState::new(
            canonical_workspace_root(&vault).unwrap(),
            Arc::new(db),
            &base.join("cache"),
        );

        let n1 = "---\ntitle: Roadmap Q4\nstatus: In Progress\ntags: [planning]\n---\nDeliver MVP.\n";
        let h1 = atomic_write_lf(&ws.root.join("Roadmap.md"), n1).unwrap();
        ws.db
            .upsert_page("Roadmap.md", 1, n1.len() as i64, &h1, &parse_note_content("Roadmap.md", n1), false)
            .unwrap();

        let hits = search_notes_impl(&ws, "Roadmap", Some("planning"), Some("In Progress"), None)
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].rel_path, "Roadmap.md");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn test_get_backlinks_and_resolve_wikilink_impl() {
        let seq = SEARCH_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let base = std::env::temp_dir().join(format!(
            "nyatat-search-test-{}-{}",
            std::process::id(),
            seq
        ));
        let vault = base.join("vault");
        let cache = base.join("cache");
        std::fs::create_dir_all(&vault).unwrap();
        let (db, _) = IndexDb::open_or_recover(&cache.join("index.db")).unwrap();
        let ws = WorkspaceState::new(canonical_workspace_root(&vault).unwrap(), Arc::new(db), &cache);

        let target_raw = "# Project Alpha\nCore spec.\n";
        let target_hash = atomic_write_lf(&ws.root.join("Projects/Alpha.md"), target_raw).unwrap();
        let target_id = ws
            .db
            .upsert_page(
                "Projects/Alpha.md",
                1,
                target_raw.len() as i64,
                &target_hash,
                &parse_note_content("Projects/Alpha.md", target_raw),
                false,
            )
            .unwrap();

        let source_raw = "# Daily\nDiscussed [[Alpha#Scope|Alpha Spec]].\n";
        let source_hash = atomic_write_lf(&ws.root.join("Daily/Today.md"), source_raw).unwrap();
        ws.db
            .upsert_page(
                "Daily/Today.md",
                1,
                source_raw.len() as i64,
                &source_hash,
                &parse_note_content("Daily/Today.md", source_raw),
                false,
            )
            .unwrap();

        let resolved = resolve_wikilink_impl(&ws, "Alpha").unwrap();
        assert_eq!(
            resolved,
            Some(ResolvedWikilink {
                rel_path: "Projects/Alpha.md".to_string()
            })
        );
        assert_eq!(resolve_wikilink_impl(&ws, "Missing Note").unwrap(), None);

        let backlinks = get_backlinks_impl(&ws, &target_id).unwrap();
        assert_eq!(backlinks.len(), 1);
        assert_eq!(backlinks[0].source_rel_path, "Daily/Today.md");
        assert_eq!(backlinks[0].source_title, "Today");
        assert_eq!(
            backlinks[0].context_line,
            "Discussed [[Alpha#Scope|Alpha Spec]]."
        );

        let _ = std::fs::remove_dir_all(&base);
    }
}
