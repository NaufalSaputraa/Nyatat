use std::collections::{BTreeSet, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{
    new_debouncer, DebounceEventResult, DebouncedEventBatch, Debouncer,
};
use nyatat_core::error::AppError;
use nyatat_core::fs_ops::{
    is_ignored_path, read_note_raw, resolve_safe_path, scan_workspace_tree, sha256_hex,
};
use nyatat_core::models::FileTreeNode;
use nyatat_core::parser::parse_note_content;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::commands::workspace::get_workspace_tree_impl;
use crate::state::{canonical_workspace_root, file_meta_ms_size, flatten_tree_files, WorkspaceState};

/// Debounce window for filesystem watcher events (300 ms).
pub const WATCHER_DEBOUNCE_MS: u64 = 300;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChangedEvent {
    pub rel_path: String,
    pub new_hash: String,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDeletedEvent {
    pub rel_path: String,
}

fn normalize_watch_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let s = path.to_string_lossy();
        if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{stripped}"));
        }
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
    }
    path.to_path_buf()
}

fn strip_prefix_platform(root: &Path, path: &Path) -> Option<PathBuf> {
    if let Ok(rel) = path.strip_prefix(root) {
        return Some(rel.to_path_buf());
    }
    #[cfg(windows)]
    {
        let root_comps: Vec<Component<'_>> = root.components().collect();
        let path_comps: Vec<Component<'_>> = path.components().collect();
        if path_comps.len() >= root_comps.len() {
            let prefix_matches =
                root_comps
                    .iter()
                    .zip(&path_comps)
                    .all(|(rc, pc)| match (rc, pc) {
                        (Component::Prefix(a), Component::Prefix(b)) => a
                            .as_os_str()
                            .to_string_lossy()
                            .eq_ignore_ascii_case(&b.as_os_str().to_string_lossy()),
                        (Component::Normal(a), Component::Normal(b)) => a
                            .to_string_lossy()
                            .eq_ignore_ascii_case(&b.to_string_lossy()),
                        (a, b) => a == b,
                    });
            if prefix_matches {
                let mut rel = PathBuf::new();
                for comp in &path_comps[root_comps.len()..] {
                    rel.push(comp.as_os_str());
                }
                return Some(rel);
            }
        }
    }
    None
}

fn abs_to_rel_path(ws_root: &Path, abs_path: &Path) -> Option<String> {
    let normalized = normalize_watch_path(abs_path);
    let rel = strip_prefix_platform(ws_root, &normalized)?;
    let mut parts = Vec::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.is_empty() {
                    return None;
                }
                parts.push(s.into_owned());
            }
            Component::CurDir | Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return None;
            }
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn is_reserved_or_hidden_rel(rel_path: &str) -> bool {
    let parts: Vec<&str> = rel_path.split('/').collect();
    for (idx, seg) in parts.iter().enumerate() {
        if seg.is_empty() || seg.starts_with('.') {
            return true;
        }
        let is_dir_or_root_reserved = idx + 1 < parts.len()
            || matches!(seg.to_ascii_lowercase().as_str(), ".git" | ".nyatat" | "assets");
        if is_dir_or_root_reserved
            && matches!(seg.to_ascii_lowercase().as_str(), ".git" | ".nyatat" | "assets")
        {
            return true;
        }
    }
    false
}

fn has_md_extension(rel_path: &str) -> bool {
    Path::new(rel_path)
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
}

fn handle_md_file_event(
    ws: &WorkspaceState,
    known_files: &mut HashSet<String>,
    processed_md: &mut HashSet<String>,
    rel_path: &str,
    tree_dirty: &mut bool,
    emit_changed: &mut impl FnMut(FileChangedEvent),
    emit_deleted: &mut impl FnMut(FileDeletedEvent),
) {
    if is_reserved_or_hidden_rel(rel_path) || is_ignored_path(&ws.root, rel_path).unwrap_or(true) {
        return;
    }

    match resolve_safe_path(&ws.root, rel_path, true) {
        Ok(safe_abs) => {
            if !safe_abs.is_file() {
                return;
            }
            let canon_root =
                canonical_workspace_root(&ws.root).unwrap_or_else(|_| ws.root.clone());
            let canonical_rel =
                abs_to_rel_path(&canon_root, &safe_abs).unwrap_or_else(|| rel_path.to_string());

            if canonical_rel != rel_path {
                let was_known_old = known_files.remove(rel_path);
                if was_known_old {
                    *tree_dirty = true;
                }
                let had_stale_db_row = ws
                    .db
                    .get_indexed_mtimes()
                    .map(|m| m.contains_key(rel_path))
                    .unwrap_or(false);
                if had_stale_db_row {
                    if let Err(err) = ws.db.delete_page_by_rel_path(rel_path) {
                        tracing::warn!(
                            rel_path = %rel_path,
                            error = %err,
                            "Watcher failed to remove stale casing row from index"
                        );
                    }
                    *tree_dirty = true;
                }
                if (was_known_old || had_stale_db_row) && !ws.is_self_delete(rel_path) {
                    emit_deleted(FileDeletedEvent {
                        rel_path: rel_path.to_string(),
                    });
                    *tree_dirty = true;
                }
                if is_reserved_or_hidden_rel(&canonical_rel)
                    || is_ignored_path(&ws.root, &canonical_rel).unwrap_or(true)
                {
                    return;
                }
            }

            if !processed_md.insert(canonical_rel.clone()) {
                return;
            }

            let raw = match read_note_raw(&safe_abs) {
                Ok(content) => content,
                Err(err) => {
                    tracing::warn!(rel_path = %canonical_rel, error = %err, "Watcher skipping unreadable note");
                    return;
                }
            };
            let disk_hash = sha256_hex(&raw);
            let source = ws.classify_file_change(&canonical_rel, &disk_hash);
            if known_files.insert(canonical_rel.clone()) {
                *tree_dirty = true;
            }

            if source == "external" {
                match file_meta_ms_size(&safe_abs) {
                    Ok((mtime_ms, file_size)) => {
                        let parsed = parse_note_content(&canonical_rel, &raw);
                        if let Err(err) = ws.db.upsert_page(
                            &canonical_rel,
                            mtime_ms,
                            file_size,
                            &disk_hash,
                            &parsed,
                            false,
                        ) {
                            tracing::warn!(
                                rel_path = %canonical_rel,
                                error = %err,
                                "Watcher failed to upsert externally changed note"
                            );
                        }
                    }
                    Err(err) => {
                        tracing::warn!(
                            rel_path = %canonical_rel,
                            error = %err,
                            "Watcher failed to read file metadata"
                        );
                    }
                }
            }

            emit_changed(FileChangedEvent {
                rel_path: canonical_rel,
                new_hash: disk_hash,
                source: source.to_string(),
            });
        }
        Err(AppError::NotFound(_)) => {
            processed_md.insert(rel_path.to_string());
            if known_files.remove(rel_path) {
                *tree_dirty = true;
            }
            if ws.is_self_delete(rel_path) {
                return;
            }
            if let Err(err) = ws.db.delete_page_by_rel_path(rel_path) {
                tracing::warn!(
                    rel_path = %rel_path,
                    error = %err,
                    "Watcher failed to delete removed note from index"
                );
            }
            emit_deleted(FileDeletedEvent {
                rel_path: rel_path.to_string(),
            });
            *tree_dirty = true;
        }
        Err(err) => {
            tracing::warn!(rel_path = %rel_path, error = %err, "Watcher skipped unsafe path");
        }
    }
}

fn reconcile_on_rescan(
    ws: &WorkspaceState,
    known_files: &mut HashSet<String>,
    emit_changed: &mut impl FnMut(FileChangedEvent),
    emit_deleted: &mut impl FnMut(FileDeletedEvent),
    emit_tree: &mut impl FnMut(Vec<FileTreeNode>),
) {
    let Ok(tree) = get_workspace_tree_impl(ws) else {
        return;
    };
    let mut disk_files = Vec::new();
    flatten_tree_files(&tree, &mut disk_files);
    let disk_set: HashSet<&str> = disk_files.iter().map(String::as_str).collect();
    let indexed = ws.db.get_indexed_mtimes().unwrap_or_default();

    let mut candidate_deleted: BTreeSet<String> = BTreeSet::new();
    for path in known_files.iter() {
        if !disk_set.contains(path.as_str()) {
            candidate_deleted.insert(path.clone());
        }
    }
    for path in indexed.keys() {
        if !disk_set.contains(path.as_str()) {
            candidate_deleted.insert(path.clone());
        }
    }

    for old_rel in candidate_deleted {
        known_files.remove(&old_rel);
        if ws.is_self_delete(&old_rel) {
            continue;
        }
        let _ = ws.db.delete_page_by_rel_path(&old_rel);
        emit_deleted(FileDeletedEvent { rel_path: old_rel });
    }

    for rel_path in disk_files {
        let was_known = !known_files.insert(rel_path.clone());
        let Ok(safe_abs) = resolve_safe_path(&ws.root, &rel_path, true) else {
            continue;
        };
        if !safe_abs.is_file() {
            continue;
        }
        let Ok((mtime_ms, file_size)) = file_meta_ms_size(&safe_abs) else {
            continue;
        };
        let needs_check = !was_known || indexed.get(&rel_path) != Some(&(mtime_ms, file_size));
        if !needs_check {
            continue;
        }
        let Ok(raw) = read_note_raw(&safe_abs) else {
            continue;
        };
        let disk_hash = sha256_hex(&raw);
        let source = ws.classify_file_change(&rel_path, &disk_hash);
        if source == "external" {
            let parsed = parse_note_content(&rel_path, &raw);
            let _ = ws
                .db
                .upsert_page(&rel_path, mtime_ms, file_size, &disk_hash, &parsed, false);
        }
        emit_changed(FileChangedEvent {
            rel_path,
            new_hash: disk_hash,
            source: source.to_string(),
        });
    }

    emit_tree(tree);
}

/// Processes a single debounced watcher batch against `ws`, updating `known_files` and `ws.db`.
pub fn process_debounced_batch(
    ws: &WorkspaceState,
    known_files: &mut HashSet<String>,
    batch: DebouncedEventBatch,
    mut emit_changed: impl FnMut(FileChangedEvent),
    mut emit_deleted: impl FnMut(FileDeletedEvent),
    mut emit_tree: impl FnMut(Vec<FileTreeNode>),
) {
    match batch {
        DebouncedEventBatch::Rescan => {
            reconcile_on_rescan(
                ws,
                known_files,
                &mut emit_changed,
                &mut emit_deleted,
                &mut emit_tree,
            );
        }
        DebouncedEventBatch::Events(events) => {
            let mut md_paths = BTreeSet::new();
            let mut non_md_paths = BTreeSet::new();

            for event in events {
                let Some(rel_path) = abs_to_rel_path(&ws.root, &event.path) else {
                    continue;
                };
                if is_reserved_or_hidden_rel(&rel_path) {
                    continue;
                }
                if is_ignored_path(&ws.root, &rel_path).unwrap_or(true) {
                    continue;
                }
                if has_md_extension(&rel_path) {
                    md_paths.insert(rel_path);
                } else {
                    non_md_paths.insert(rel_path);
                }
            }

            let mut tree_dirty = false;
            let mut processed_md = HashSet::new();

            for rel_path in md_paths {
                handle_md_file_event(
                    ws,
                    known_files,
                    &mut processed_md,
                    &rel_path,
                    &mut tree_dirty,
                    &mut emit_changed,
                    &mut emit_deleted,
                );
            }

            if !non_md_paths.is_empty() {
                let mut cached_indexed: Option<Vec<String>> = None;
                let canon_root =
                    canonical_workspace_root(&ws.root).unwrap_or_else(|_| ws.root.clone());

                for dir_rel in non_md_paths {
                    match resolve_safe_path(&ws.root, &dir_rel, true) {
                        Ok(safe_abs) if safe_abs.is_dir() => {
                            let canon_dir = abs_to_rel_path(&canon_root, &safe_abs)
                                .unwrap_or_else(|| dir_rel.clone());
                            if canon_dir != dir_rel {
                                let old_prefix = format!("{dir_rel}/");
                                if cached_indexed.is_none() {
                                    cached_indexed = Some(
                                        ws.db
                                            .get_indexed_mtimes()
                                            .unwrap_or_default()
                                            .into_keys()
                                            .collect(),
                                    );
                                }
                                let mut stale_children = BTreeSet::new();
                                for p in known_files.iter() {
                                    if p.starts_with(&old_prefix) {
                                        stale_children.insert(p.clone());
                                    }
                                }
                                if let Some(ref indexed) = cached_indexed {
                                    for p in indexed {
                                        if p.starts_with(&old_prefix) {
                                            stale_children.insert(p.clone());
                                        }
                                    }
                                }
                                for child in stale_children {
                                    handle_md_file_event(
                                        ws,
                                        known_files,
                                        &mut processed_md,
                                        &child,
                                        &mut tree_dirty,
                                        &mut emit_changed,
                                        &mut emit_deleted,
                                    );
                                }
                            }
                            if let Ok(tree) = scan_workspace_tree(&ws.root) {
                                let mut files = Vec::new();
                                flatten_tree_files(&tree, &mut files);
                                let prefix = format!("{canon_dir}/");
                                for child in files {
                                    if child.starts_with(&prefix)
                                        && !known_files.contains(&child)
                                        && !processed_md.contains(&child)
                                    {
                                        handle_md_file_event(
                                            ws,
                                            known_files,
                                            &mut processed_md,
                                            &child,
                                            &mut tree_dirty,
                                            &mut emit_changed,
                                            &mut emit_deleted,
                                        );
                                    }
                                }
                            }
                        }
                        Err(AppError::NotFound(_)) => {
                            let prefix = format!("{dir_rel}/");
                            if cached_indexed.is_none() {
                                cached_indexed = Some(
                                    ws.db
                                        .get_indexed_mtimes()
                                        .unwrap_or_default()
                                        .into_keys()
                                        .collect(),
                                );
                            }
                            let mut children = BTreeSet::new();
                            for p in known_files.iter() {
                                if p.starts_with(&prefix) {
                                    children.insert(p.clone());
                                }
                            }
                            if let Some(ref indexed) = cached_indexed {
                                for p in indexed {
                                    if p.starts_with(&prefix) {
                                        children.insert(p.clone());
                                    }
                                }
                            }
                            for child in children {
                                if !processed_md.contains(&child) {
                                    handle_md_file_event(
                                        ws,
                                        known_files,
                                        &mut processed_md,
                                        &child,
                                        &mut tree_dirty,
                                        &mut emit_changed,
                                        &mut emit_deleted,
                                    );
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }

            if tree_dirty {
                if let Ok(tree) = get_workspace_tree_impl(ws) {
                    emit_tree(tree);
                }
            }
        }
        _ => {}
    }
}

/// Starts a 300 ms debounced recursive filesystem watcher for `ws.root`.
pub fn start_workspace_watcher(
    app: AppHandle,
    ws: Arc<WorkspaceState>,
    expected_gen: u64,
    gen_counter: Arc<AtomicU64>,
) -> Result<Debouncer<RecommendedWatcher>, AppError> {
    let initial_files = scan_workspace_tree(&ws.root).map(|tree| {
        let mut files = Vec::new();
        flatten_tree_files(&tree, &mut files);
        files.into_iter().collect::<HashSet<String>>()
    })?;
    let known_files = Mutex::new(initial_files);
    let ws_for_cb = Arc::clone(&ws);
    let watch_root = ws.root.clone();

    let mut debouncer = new_debouncer(
        Duration::from_millis(WATCHER_DEBOUNCE_MS),
        move |res: DebounceEventResult| {
            if gen_counter.load(Ordering::Acquire) != expected_gen {
                return;
            }
            match res {
                Ok(batch) => {
                    let Ok(mut known_guard) = known_files.lock() else {
                        return;
                    };
                    process_debounced_batch(
                        &ws_for_cb,
                        &mut known_guard,
                        batch,
                        |evt| {
                            if let Err(err) = app.emit("nyatat://file-changed", &evt) {
                                tracing::warn!(error = %err, "Failed to emit nyatat://file-changed");
                            }
                        },
                        |evt| {
                            if let Err(err) = app.emit("nyatat://file-deleted", &evt) {
                                tracing::warn!(error = %err, "Failed to emit nyatat://file-deleted");
                            }
                        },
                        |tree| {
                            if let Err(err) = app.emit("nyatat://tree-updated", &tree) {
                                tracing::warn!(error = %err, "Failed to emit nyatat://tree-updated");
                            }
                        },
                    );
                }
                Err(err) => {
                    tracing::warn!(error = %err, "Filesystem watcher error");
                }
            }
        },
    )
    .map_err(|e| AppError::IoError(format!("Failed to initialize filesystem watcher: {e}")))?;

    debouncer
        .watcher()
        .watch(&watch_root, RecursiveMode::Recursive)
        .map_err(|e| AppError::IoError(format!("Failed to watch workspace directory: {e}")))?;

    Ok(debouncer)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use notify_debouncer_mini::{DebouncedEvent, DebouncedEventBatch, DebouncedEventKind};
    use nyatat_core::db::IndexDb;
    use nyatat_core::fs_ops::{atomic_write_lf, scan_workspace_tree, sha256_hex};
    use nyatat_core::parser::parse_note_content;

    use super::*;
    use crate::state::{canonical_workspace_root, flatten_tree_files, SelfWriteEntry, WorkspaceState};

    static WATCHER_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempWatcherVault {
        base: PathBuf,
        ws: WorkspaceState,
    }

    impl TempWatcherVault {
        fn new() -> Self {
            let seq = WATCHER_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let base = std::env::temp_dir().join(format!(
                "nyatat-watcher-test-{}-{}",
                std::process::id(),
                seq
            ));
            let vault_dir = base.join("vault");
            let cache_dir = base.join("cache");
            std::fs::create_dir_all(&vault_dir).unwrap();
            let (db, _) = IndexDb::open_or_recover(&cache_dir.join("index.db")).unwrap();
            let canon = canonical_workspace_root(&vault_dir).unwrap();
            let ws = WorkspaceState::new(canon, Arc::new(db), &cache_dir);
            Self { base, ws }
        }
    }

    impl Drop for TempWatcherVault {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.base);
        }
    }

    fn seed_known_files(ws: &WorkspaceState) -> HashSet<String> {
        let tree = scan_workspace_tree(&ws.root).unwrap();
        let mut files = Vec::new();
        flatten_tree_files(&tree, &mut files);
        files.into_iter().collect()
    }

    #[test]
    fn test_self_write_suppression_is_hash_aware() {
        let vault = TempWatcherVault::new();
        let rel = "Notes/Alpha.md";
        let abs = vault.ws.root.join(rel);
        let v1 = "# Alpha\nVersion 1\n";
        let h1 = atomic_write_lf(&abs, v1).unwrap();
        vault
            .ws
            .db
            .upsert_page(
                rel,
                1000,
                v1.len() as i64,
                &h1,
                &parse_note_content(rel, v1),
                false,
            )
            .unwrap();

        let mut known = seed_known_files(&vault.ws);

        // 1. Record self write (rel, H1) -> same hash classifies as "self"
        vault.ws.record_self_write(rel, Some(&h1));
        assert_eq!(vault.ws.classify_file_change(rel, &h1), "self");

        let mut changed_events = Vec::new();
        let mut deleted_events = Vec::new();
        let mut tree_events = Vec::new();
        process_debounced_batch(
            &vault.ws,
            &mut known,
            DebouncedEventBatch::Events(vec![DebouncedEvent::new(
                abs.clone(),
                DebouncedEventKind::Any,
            )]),
            |e| changed_events.push(e),
            |e| deleted_events.push(e),
            |t| tree_events.push(t),
        );

        assert_eq!(changed_events.len(), 1);
        assert_eq!(
            changed_events[0],
            FileChangedEvent {
                rel_path: rel.to_string(),
                new_hash: h1.clone(),
                source: "self".to_string(),
            }
        );
        assert!(deleted_events.is_empty());
        assert!(tree_events.is_empty());

        // 2. External modification within 2s window produces different hash H2 -> MUST classify as "external" and re-index
        let v2 = "# Alpha\nExternal edit unique_token_xyz\n";
        let h2 = atomic_write_lf(&abs, v2).unwrap();
        assert_ne!(h1, h2);
        assert_eq!(vault.ws.classify_file_change(rel, &h2), "external");

        changed_events.clear();
        process_debounced_batch(
            &vault.ws,
            &mut known,
            DebouncedEventBatch::Events(vec![DebouncedEvent::new(
                abs.clone(),
                DebouncedEventKind::Any,
            )]),
            |e| changed_events.push(e),
            |e| deleted_events.push(e),
            |t| tree_events.push(t),
        );

        assert_eq!(changed_events.len(), 1);
        assert_eq!(
            changed_events[0],
            FileChangedEvent {
                rel_path: rel.to_string(),
                new_hash: h2.clone(),
                source: "external".to_string(),
            }
        );
        let hits = vault
            .ws
            .db
            .search_notes("unique_token_xyz", None, None, 10)
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].rel_path, rel);

        // 3. Expired self-write entry (> 2s) must classify even H1 as "external"
        {
            let mut guard = vault.ws.self_writes.write().unwrap();
            guard.insert(
                rel.to_string(),
                SelfWriteEntry {
                    hash: Some(h2.clone()),
                    expires_at: Instant::now() - Duration::from_secs(1),
                },
            );
        }
        assert_eq!(vault.ws.classify_file_change(rel, &h2), "external");
        let _ = sha256_hex(v2);
    }

    #[test]
    fn test_watcher_filters_ignored_paths_and_suppresses_self_deletes() {
        let vault = TempWatcherVault::new();
        std::fs::write(vault.ws.root.join(".nyatatignore"), "Private/\n").unwrap();

        let secret_abs = vault.ws.root.join("Private/Secret.md");
        let git_abs = vault.ws.root.join(".git/HEAD.md");
        let nyatat_abs = vault.ws.root.join(".nyatat/internal.md");
        let asset_md_abs = vault.ws.root.join("assets/readme.md");
        let dotfile_abs = vault.ws.root.join(".hidden.md");
        let non_md_abs = vault.ws.root.join("Notes/diagram.png");

        atomic_write_lf(&secret_abs, "# Secret\n").unwrap();
        atomic_write_lf(&git_abs, "ref: main\n").unwrap();
        atomic_write_lf(&nyatat_abs, "internal\n").unwrap();
        atomic_write_lf(&asset_md_abs, "asset doc\n").unwrap();
        atomic_write_lf(&dotfile_abs, "hidden\n").unwrap();
        std::fs::create_dir_all(non_md_abs.parent().unwrap()).unwrap();
        std::fs::write(&non_md_abs, b"PNG").unwrap();

        let self_del_rel = "Notes/SelfDeleted.md";
        let self_del_abs = vault.ws.root.join(self_del_rel);
        let self_del_h = atomic_write_lf(&self_del_abs, "# Self\n").unwrap();
        vault
            .ws
            .db
            .upsert_page(
                self_del_rel,
                1000,
                7,
                &self_del_h,
                &parse_note_content(self_del_rel, "# Self\n"),
                false,
            )
            .unwrap();

        let ext_del_rel = "Notes/ExtDeleted.md";
        let ext_del_abs = vault.ws.root.join(ext_del_rel);
        let ext_del_h = atomic_write_lf(&ext_del_abs, "# Ext\n").unwrap();
        vault
            .ws
            .db
            .upsert_page(
                ext_del_rel,
                1000,
                6,
                &ext_del_h,
                &parse_note_content(ext_del_rel, "# Ext\n"),
                false,
            )
            .unwrap();

        let mut known = seed_known_files(&vault.ws);

        // Simulate self-delete (already deleted from DB & recorded as None) + external delete
        vault.ws.record_self_write(self_del_rel, None);
        std::fs::remove_file(&self_del_abs).unwrap();
        vault.ws.db.delete_page_by_rel_path(self_del_rel).unwrap();

        std::fs::remove_file(&ext_del_abs).unwrap();

        let mut changed = Vec::new();
        let mut deleted = Vec::new();
        let mut trees = Vec::new();
        process_debounced_batch(
            &vault.ws,
            &mut known,
            DebouncedEventBatch::Events(vec![
                DebouncedEvent::new(secret_abs, DebouncedEventKind::Any),
                DebouncedEvent::new(git_abs, DebouncedEventKind::Any),
                DebouncedEvent::new(nyatat_abs, DebouncedEventKind::Any),
                DebouncedEvent::new(asset_md_abs, DebouncedEventKind::Any),
                DebouncedEvent::new(dotfile_abs, DebouncedEventKind::Any),
                DebouncedEvent::new(non_md_abs, DebouncedEventKind::Any),
                DebouncedEvent::new(self_del_abs, DebouncedEventKind::Any),
                DebouncedEvent::new(ext_del_abs, DebouncedEventKind::Any),
            ]),
            |e| changed.push(e),
            |e| deleted.push(e),
            |t| trees.push(t),
        );

        assert!(
            changed.is_empty(),
            "ignored/non-md files must not emit file-changed: {changed:?}"
        );
        assert_eq!(
            deleted,
            vec![FileDeletedEvent {
                rel_path: ext_del_rel.to_string()
            }]
        );
        assert!(
            !vault
                .ws
                .db
                .get_indexed_mtimes()
                .unwrap()
                .contains_key(ext_del_rel),
            "external delete must remove page from SQLite index"
        );
        assert_eq!(trees.len(), 1);
    }

    #[test]
    fn test_watcher_handles_rescan_reconciliation() {
        let vault = TempWatcherVault::new();
        let a_rel = "A.md";
        let a_abs = vault.ws.root.join(a_rel);
        let a_h = atomic_write_lf(&a_abs, "# A\n").unwrap();
        vault
            .ws
            .db
            .upsert_page(
                a_rel,
                1000,
                4,
                &a_h,
                &parse_note_content(a_rel, "# A\n"),
                false,
            )
            .unwrap();

        let mut known = seed_known_files(&vault.ws);

        // Remove A.md and add B.md while events were dropped -> Rescan must reconcile both
        std::fs::remove_file(&a_abs).unwrap();
        let b_rel = "Folder/B.md";
        let b_abs = vault.ws.root.join(b_rel);
        let b_h = atomic_write_lf(&b_abs, "# B\nRescanned note\n").unwrap();

        let mut changed = Vec::new();
        let mut deleted = Vec::new();
        let mut trees = Vec::new();
        process_debounced_batch(
            &vault.ws,
            &mut known,
            DebouncedEventBatch::Rescan,
            |e| changed.push(e),
            |e| deleted.push(e),
            |t| trees.push(t),
        );

        assert_eq!(
            deleted,
            vec![FileDeletedEvent {
                rel_path: a_rel.to_string()
            }]
        );
        assert_eq!(
            changed,
            vec![FileChangedEvent {
                rel_path: b_rel.to_string(),
                new_hash: b_h,
                source: "external".to_string(),
            }]
        );
        assert_eq!(trees.len(), 1);
        assert!(vault.ws.db.get_indexed_mtimes().unwrap().contains_key(b_rel));
        assert!(!vault.ws.db.get_indexed_mtimes().unwrap().contains_key(a_rel));
    }

    #[test]
    fn test_live_notify_debouncer_delivers_external_write() {
        let vault = TempWatcherVault::new();
        let (tx, rx) = std::sync::mpsc::channel();
        let mut debouncer = new_debouncer(Duration::from_millis(300), tx).unwrap();
        debouncer
            .watcher()
            .watch(&vault.ws.root, RecursiveMode::Recursive)
            .unwrap();

        let rel = "Live/Note.md";
        let abs = vault.ws.root.join(rel);
        let expected_hash = atomic_write_lf(&abs, "# Live Note\nExternal live write\n").unwrap();

        let mut known = HashSet::new();
        let mut changed = Vec::new();
        let mut tree_count = 0usize;
        let deadline = Instant::now() + Duration::from_secs(5);

        while Instant::now() < deadline && changed.is_empty() {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if let Ok(Ok(batch)) = rx.recv_timeout(remaining) {
                process_debounced_batch(
                    &vault.ws,
                    &mut known,
                    batch,
                    |e| changed.push(e),
                    |_| {},
                    |_| tree_count += 1,
                );
            }
        }

        assert_eq!(changed.len(), 1, "expected debounced file-changed event");
        assert_eq!(changed[0].rel_path, rel);
        assert_eq!(changed[0].new_hash, expected_hash);
        assert_eq!(changed[0].source, "external");
        assert!(tree_count >= 1);
    }

    #[test]
    fn test_all_write_commands_record_self_writes() {
        use nyatat_core::models::{Priority, SmartInputKind, SmartInputPreview, SnapshotReason};

        use crate::commands::notes::{
            create_note_impl, delete_folder_impl, delete_note_impl, rename_folder_impl,
            rename_note_impl, save_note_impl,
        };
        use crate::commands::snapshots::restore_snapshot_impl;
        use crate::commands::tasks::{
            convert_to_task_impl, smart_capture_impl, toggle_inline_task_impl,
            update_note_properties_impl,
        };
        use crate::commands::workspace::{migrate_incomplete_tasks_impl, open_daily_note_impl};

        let vault = TempWatcherVault::new();

        // 1. create_note_impl
        let created = create_note_impl(&vault.ws, "Notes", "Alpha", None).unwrap();
        assert_eq!(
            vault
                .ws
                .classify_file_change(&created.rel_path, &created.content_hash),
            "self"
        );

        // 2. save_note_impl (also seeds a snapshot for restore_snapshot_impl later)
        let saved = save_note_impl(
            &vault.ws,
            &created.rel_path,
            &created.content_hash,
            Some("# Alpha\n- [ ] Task one\n"),
            None,
            None,
            Some(SnapshotReason::PreAi),
        )
        .unwrap();
        assert_eq!(
            vault
                .ws
                .classify_file_change(&created.rel_path, &saved.content_hash),
            "self"
        );

        // 3. toggle_inline_task_impl
        let toggled =
            toggle_inline_task_impl(&vault.ws, &created.rel_path, 1, &saved.content_hash).unwrap();
        assert_eq!(
            vault
                .ws
                .classify_file_change(&created.rel_path, &toggled.new_content_hash),
            "self"
        );

        // 4. update_note_properties_impl
        let mut patch = serde_json::Map::new();
        patch.insert("status".to_string(), serde_json::json!("In Progress"));
        let prop_saved = update_note_properties_impl(
            &vault.ws,
            &created.rel_path,
            &patch,
            &toggled.new_content_hash,
        )
        .unwrap();
        assert_eq!(
            vault
                .ws
                .classify_file_change(&created.rel_path, &prop_saved.content_hash),
            "self"
        );

        // 5. restore_snapshot_impl
        let snaps = vault.ws.snapshots.list_snapshots(&created.rel_path).unwrap();
        let restored = restore_snapshot_impl(
            &vault.ws,
            &created.rel_path,
            &snaps[0].snapshot_id,
            &prop_saved.content_hash,
        )
        .unwrap();
        assert_eq!(
            vault
                .ws
                .classify_file_change(&created.rel_path, &restored.content_hash),
            "self"
        );

        // 6. convert_to_task_impl
        let with_task = save_note_impl(
            &vault.ws,
            &created.rel_path,
            &restored.content_hash,
            Some("# Alpha\n- [ ] Extract me !high\n"),
            None,
            None,
            None,
        )
        .unwrap();
        let converted =
            convert_to_task_impl(&vault.ws, &created.rel_path, 1, &with_task.content_hash).unwrap();
        assert_eq!(
            vault
                .ws
                .classify_file_change(&converted.task_note.rel_path, &converted.task_note.content_hash),
            "self"
        );
        assert_eq!(
            vault
                .ws
                .classify_file_change(&created.rel_path, &converted.updated_source_hash),
            "self"
        );

        // 7. smart_capture_impl
        let cap = smart_capture_impl(
            &vault.ws,
            &[SmartInputPreview {
                kind: SmartInputKind::Task,
                title: "Captured Item".to_string(),
                due_date: None,
                reminder_at: None,
                priority: Some(Priority::Low),
                recurrence: None,
                tags: Vec::new(),
                target_folder: "Tasks".to_string(),
            }],
        )
        .unwrap();
        let cap_raw = nyatat_core::fs_ops::read_note_raw(&vault.ws.root.join(&cap.created_paths[0])).unwrap();
        assert_eq!(
            vault
                .ws
                .classify_file_change(&cap.created_paths[0], &sha256_hex(&cap_raw)),
            "self"
        );

        // 8. open_daily_note_impl & 9. migrate_incomplete_tasks_impl
        let yest = open_daily_note_impl(&vault.ws, Some("2026-12-07")).unwrap();
        assert_eq!(
            vault
                .ws
                .classify_file_change(&yest.rel_path, &yest.content_hash),
            "self"
        );
        save_note_impl(
            &vault.ws,
            &yest.rel_path,
            &yest.content_hash,
            Some("# 2026-12-07\n- [ ] Carry over task\n"),
            None,
            None,
            None,
        )
        .unwrap();
        let migrated = migrate_incomplete_tasks_impl(&vault.ws, "2026-12-07", "2026-12-08").unwrap();
        assert_eq!(migrated.moved_count, 1);
        let today_raw =
            nyatat_core::fs_ops::read_note_raw(&vault.ws.root.join("Daily/2026-12-08.md")).unwrap();
        assert_eq!(
            vault
                .ws
                .classify_file_change("Daily/2026-12-08.md", &sha256_hex(&today_raw)),
            "self"
        );

        // 10. rename_note_impl & 11. delete_note_impl
        let renamed = rename_note_impl(&vault.ws, &created.rel_path, "Notes/Beta.md").unwrap();
        assert!(vault.ws.is_self_delete(&created.rel_path));
        let beta_raw =
            nyatat_core::fs_ops::read_note_raw(&vault.ws.root.join(&renamed.new_rel_path)).unwrap();
        assert_eq!(
            vault
                .ws
                .classify_file_change(&renamed.new_rel_path, &sha256_hex(&beta_raw)),
            "self"
        );
        delete_note_impl(&vault.ws, &renamed.new_rel_path).unwrap();
        assert!(vault.ws.is_self_delete(&renamed.new_rel_path));

        // 12. rename_folder_impl & 13. delete_folder_impl
        let f_note = create_note_impl(&vault.ws, "DirA", "Child", None).unwrap();
        rename_folder_impl(&vault.ws, "DirA", "DirB").unwrap();
        assert!(vault.ws.is_self_delete(&f_note.rel_path));
        let dirb_raw =
            nyatat_core::fs_ops::read_note_raw(&vault.ws.root.join("DirB/Child.md")).unwrap();
        assert_eq!(
            vault
                .ws
                .classify_file_change("DirB/Child.md", &sha256_hex(&dirb_raw)),
            "self"
        );
        delete_folder_impl(&vault.ws, "DirB").unwrap();
        assert!(vault.ws.is_self_delete("DirB/Child.md"));
    }

    #[test]
    fn test_windows_case_only_rename_event_with_old_casing_uses_canonical_path() {
        let vault = TempWatcherVault::new();
        let old_rel = "Notes/alpha.md";
        let new_rel = "Notes/Alpha.md";
        let old_abs = vault.ws.root.join(old_rel);
        let initial = "# alpha\nCase rename body\n";
        let h1 = atomic_write_lf(&old_abs, initial).unwrap();
        vault
            .ws
            .db
            .upsert_page(
                old_rel,
                1000,
                initial.len() as i64,
                &h1,
                &parse_note_content(old_rel, initial),
                false,
            )
            .unwrap();

        let mut known = seed_known_files(&vault.ws);
        assert!(known.contains(old_rel));

        // Perform a case-only rename via Nyatat's command helper.
        let renamed = crate::commands::notes::rename_note_impl(&vault.ws, old_rel, new_rel).unwrap();
        assert_eq!(renamed.new_rel_path, new_rel);

        // On case-insensitive filesystems (e.g. Windows NTFS), resolving the old casing succeeds
        // and points to the new canonical casing on disk.
        let case_insensitive_fs = vault.ws.root.join(old_rel).exists();
        if !case_insensitive_fs {
            return;
        }

        let new_abs = vault.ws.root.join(new_rel);
        let new_raw = nyatat_core::fs_ops::read_note_raw(&new_abs).unwrap();
        let expected_hash = sha256_hex(&new_raw);

        // Simulate notify emitting an event with the OLD casing path (`Notes/alpha.md`).
        let mut changed = Vec::new();
        let mut deleted = Vec::new();
        let mut trees = Vec::new();
        process_debounced_batch(
            &vault.ws,
            &mut known,
            DebouncedEventBatch::Events(vec![DebouncedEvent::new(
                vault.ws.root.join(old_rel),
                DebouncedEventKind::Any,
            )]),
            |e| changed.push(e),
            |e| deleted.push(e),
            |t| trees.push(t),
        );

        assert_eq!(
            changed,
            vec![FileChangedEvent {
                rel_path: new_rel.to_string(),
                new_hash: expected_hash.clone(),
                source: "self".to_string(),
            }]
        );
        assert!(deleted.is_empty());
        assert!(known.contains(new_rel));
        assert!(!known.contains(old_rel));

        let indexed = vault.ws.db.get_indexed_mtimes().unwrap();
        assert_eq!(indexed.len(), 1, "must not duplicate pages row: {indexed:?}");
        assert!(indexed.contains_key(new_rel));
        assert!(!indexed.contains_key(old_rel));

        // Also verify an external case-only rename + old-casing event cleans stale DB row without duplication.
        let ext_old_rel = "Notes/beta.md";
        let ext_new_rel = "Notes/Beta.md";
        let ext_old_abs = vault.ws.root.join(ext_old_rel);
        let ext_new_abs = vault.ws.root.join(ext_new_rel);
        let ext_raw = "# beta\nExternal case rename\n";
        let ext_h = atomic_write_lf(&ext_old_abs, ext_raw).unwrap();
        vault
            .ws
            .db
            .upsert_page(
                ext_old_rel,
                1000,
                ext_raw.len() as i64,
                &ext_h,
                &parse_note_content(ext_old_rel, ext_raw),
                false,
            )
            .unwrap();
        known.insert(ext_old_rel.to_string());

        std::fs::rename(&ext_old_abs, &ext_new_abs).unwrap();

        changed.clear();
        deleted.clear();
        process_debounced_batch(
            &vault.ws,
            &mut known,
            DebouncedEventBatch::Events(vec![
                DebouncedEvent::new(vault.ws.root.join(ext_old_rel), DebouncedEventKind::Any),
                DebouncedEvent::new(ext_new_abs, DebouncedEventKind::Any),
            ]),
            |e| changed.push(e),
            |e| deleted.push(e),
            |_| {},
        );

        assert_eq!(
            changed,
            vec![FileChangedEvent {
                rel_path: ext_new_rel.to_string(),
                new_hash: ext_h,
                source: "external".to_string(),
            }]
        );
        assert_eq!(
            deleted,
            vec![FileDeletedEvent {
                rel_path: ext_old_rel.to_string(),
            }]
        );
        let indexed_after = vault.ws.db.get_indexed_mtimes().unwrap();
        assert_eq!(indexed_after.len(), 2, "must contain only Alpha.md and Beta.md: {indexed_after:?}");
        assert!(indexed_after.contains_key(new_rel));
        assert!(indexed_after.contains_key(ext_new_rel));
        assert!(!indexed_after.contains_key(ext_old_rel));
    }
}
