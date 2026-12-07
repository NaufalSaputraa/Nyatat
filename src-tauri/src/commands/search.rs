use nyatat_core::error::AppError;
use nyatat_core::models::SearchHit;

use crate::state::{run_blocking, AppState, WorkspaceState};

const DEFAULT_SEARCH_LIMIT: usize = 50;
const MAX_SEARCH_LIMIT: usize = 500;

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

#[tauri::command]
pub async fn search_notes(
    state: tauri::State<'_, AppState>,
    query: String,
    tag: Option<String>,
    status: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<SearchHit>, AppError> {
    let ws = state.active_workspace()?;
    run_blocking(move || {
        search_notes_impl(&ws, &query, tag.as_deref(), status.as_deref(), limit)
    })
    .await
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
        let ws = WorkspaceState::new(canonical_workspace_root(&vault).unwrap(), Arc::new(db));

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
}
