use std::path::Path;
use std::sync::Arc;

use nyatat_core::error::AppError;
use nyatat_core::fs_ops::{read_note_raw, resolve_safe_path, sha256_hex};
use nyatat_core::models::{
    ImportSummary, NoteDocument, SnapshotDiff, SnapshotEntry, SnapshotReason,
};
use tauri::Emitter;

use crate::commands::notes::read_note_impl;
use crate::commands::workspace::get_workspace_tree_impl;
use crate::state::{
    ensure_main_window, ensure_note_rel_path, run_blocking, write_and_index_note, AppState,
    WorkspaceState,
};

pub fn list_snapshots_impl(
    ws: &WorkspaceState,
    rel_path: &str,
) -> Result<Vec<SnapshotEntry>, AppError> {
    ensure_note_rel_path(rel_path)?;
    resolve_safe_path(&ws.root, rel_path, false)?;
    ws.snapshots.list_snapshots(rel_path)
}

pub fn diff_snapshot_impl(
    ws: &WorkspaceState,
    rel_path: &str,
    snapshot_id: &str,
) -> Result<SnapshotDiff, AppError> {
    ensure_note_rel_path(rel_path)?;
    let abs_path = resolve_safe_path(&ws.root, rel_path, true)?;
    if abs_path.is_dir() {
        return Err(AppError::InvalidPath(format!(
            "Path is a directory, not a note: {rel_path}"
        )));
    }
    let current_content = read_note_raw(&abs_path)?;
    ws.snapshots
        .diff_snapshot(rel_path, snapshot_id, &current_content)
}

pub fn restore_snapshot_impl(
    ws: &WorkspaceState,
    rel_path: &str,
    snapshot_id: &str,
    expected_hash: &str,
) -> Result<NoteDocument, AppError> {
    ensure_note_rel_path(rel_path)?;
    let abs_path = resolve_safe_path(&ws.root, rel_path, true)?;
    if abs_path.is_dir() {
        return Err(AppError::InvalidPath(format!(
            "Path is a directory, not a note: {rel_path}"
        )));
    }

    let disk_raw = read_note_raw(&abs_path)?;
    let disk_hash = sha256_hex(&disk_raw);
    if disk_hash != expected_hash {
        return Err(AppError::ConflictDetected {
            message: format!("Note '{rel_path}' was modified externally"),
            disk_hash,
            disk_content: disk_raw,
        });
    }

    // Read & decompress snapshot before creating PreConflict or mutating disk
    // so corrupt `.md.zst` bytes or missing IDs abort without side effects.
    let restored_content = ws.snapshots.read_snapshot_content(rel_path, snapshot_id)?;

    ws.create_snapshot_if_needed(rel_path, &disk_raw, Some(SnapshotReason::PreConflict))?;
    write_and_index_note(ws, rel_path, &abs_path, &restored_content, false)?;
    read_note_impl(ws, rel_path)
}

pub fn import_notion_zip_impl(
    ws: &WorkspaceState,
    zip_path: &Path,
    target_folder: &str,
) -> Result<ImportSummary, AppError> {
    nyatat_core::importer::import_notion_zip(zip_path, &ws.root, target_folder, &ws.db)
}

#[tauri::command]
pub async fn list_snapshots(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    rel_path: String,
) -> Result<Vec<SnapshotEntry>, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || list_snapshots_impl(&ws, &rel_path)).await
}

#[tauri::command]
pub async fn diff_snapshot(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    rel_path: String,
    snapshot_id: String,
) -> Result<SnapshotDiff, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || diff_snapshot_impl(&ws, &rel_path, &snapshot_id)).await
}

#[tauri::command]
pub async fn restore_snapshot(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    rel_path: String,
    snapshot_id: String,
    expected_hash: String,
) -> Result<NoteDocument, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || restore_snapshot_impl(&ws, &rel_path, &snapshot_id, &expected_hash)).await
}

#[tauri::command]
pub async fn import_notion_zip(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    zip_path: String,
    target_folder: String,
) -> Result<ImportSummary, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    let ws_import = Arc::clone(&ws);
    let summary = run_blocking(move || {
        import_notion_zip_impl(&ws_import, Path::new(&zip_path), &target_folder)
    })
    .await?;

    let ws_tree = Arc::clone(&ws);
    if let Ok(tree) = run_blocking(move || get_workspace_tree_impl(&ws_tree)).await {
        let _ = app.emit("nyatat://tree-updated", tree);
    }

    Ok(summary)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    use chrono::{Duration, Utc};
    use nyatat_core::db::IndexDb;
    use nyatat_core::error::AppError;
    use nyatat_core::fs_ops::{atomic_write_lf, sha256_hex};
    use nyatat_core::models::{DiffLineKind, SnapshotReason};
    use nyatat_core::parser::parse_note_content;

    use super::*;
    use crate::commands::notes::{delete_folder_impl, delete_note_impl, save_note_impl};
    use crate::state::{canonical_workspace_root, WorkspaceState};

    static SNAP_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TestSnapVault {
        base: PathBuf,
        ws: WorkspaceState,
    }

    impl TestSnapVault {
        fn new() -> Self {
            let seq = SNAP_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let base = std::env::temp_dir().join(format!(
                "nyatat-snap-test-{}-{}",
                std::process::id(),
                seq
            ));
            let vault_dir = base.join("vault");
            let cache_dir = base.join("cache");
            let db_path = cache_dir.join("index.db");
            std::fs::create_dir_all(&vault_dir).unwrap();
            let (db, _) = IndexDb::open_or_recover(&db_path).unwrap();
            let canon = canonical_workspace_root(&vault_dir).unwrap();
            let ws = WorkspaceState::new(canon, Arc::new(db), &cache_dir);
            Self { base, ws }
        }
    }

    impl Drop for TestSnapVault {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.base);
        }
    }

    #[test]
    fn test_restore_snapshot_captures_pre_conflict_and_checks_expected_hash() {
        let vault = TestSnapVault::new();
        let rel = "Notes/Plan.md";
        let abs = vault.ws.root.join(rel);
        let v1 = "# Plan\nVersion 1\n";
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

        let v2 = "# Plan\nVersion 2\n";
        let s2 = save_note_impl(&vault.ws, rel, &h1, None, Some(v2), None, None).unwrap();
        let h2 = s2.content_hash;

        let snaps = list_snapshots_impl(&vault.ws, rel).unwrap();
        assert_eq!(snaps.len(), 1);
        assert_eq!(snaps[0].reason, SnapshotReason::Periodic);
        let snap_v1_id = snaps[0].snapshot_id.clone();

        let diff = diff_snapshot_impl(&vault.ws, rel, &snap_v1_id).unwrap();
        assert_eq!(diff.snapshot_id, snap_v1_id);
        assert!(diff
            .lines
            .iter()
            .any(|l| l.kind == DiffLineKind::Delete && l.text == "Version 1"));
        assert!(diff
            .lines
            .iter()
            .any(|l| l.kind == DiffLineKind::Insert && l.text == "Version 2"));

        // Stale expected_hash must fail with ConflictDetected and never mutate disk or snapshots
        let err = restore_snapshot_impl(&vault.ws, rel, &snap_v1_id, "stale-hash").unwrap_err();
        match err {
            AppError::ConflictDetected {
                disk_hash,
                disk_content,
                ..
            } => {
                assert_eq!(disk_hash, h2);
                assert_eq!(disk_content, v2);
            }
            other => panic!("Expected ConflictDetected, got {other:?}"),
        }
        assert_eq!(std::fs::read_to_string(&abs).unwrap(), v2);
        assert_eq!(list_snapshots_impl(&vault.ws, rel).unwrap().len(), 1);

        // Corrupt snapshot must fail with IoError before capturing PreConflict or touching disk
        let corrupt_entry = vault
            .ws
            .snapshots
            .create_snapshot(rel, "temp", SnapshotReason::PreAi)
            .unwrap();
        let root16 = &sha256_hex(&vault.ws.root.to_string_lossy())[..16];
        let file16 = &sha256_hex(rel)[..16];
        let corrupt_path = vault
            .base
            .join("cache")
            .join("snapshots")
            .join(root16)
            .join(file16)
            .join(format!("{}.md.zst", corrupt_entry.snapshot_id));
        std::fs::write(&corrupt_path, b"corrupt-zstd-payload").unwrap();

        let corrupt_err =
            restore_snapshot_impl(&vault.ws, rel, &corrupt_entry.snapshot_id, &h2).unwrap_err();
        assert!(matches!(corrupt_err, AppError::IoError(_)));
        assert_eq!(std::fs::read_to_string(&abs).unwrap(), v2);
        assert!(
            !list_snapshots_impl(&vault.ws, rel)
                .unwrap()
                .iter()
                .any(|s| s.reason == SnapshotReason::PreConflict)
        );

        // Valid expected_hash creates PreConflict snapshot of v2 and restores v1
        let restored_doc = restore_snapshot_impl(&vault.ws, rel, &snap_v1_id, &h2).unwrap();
        assert_eq!(restored_doc.raw_content, v1);
        assert_eq!(restored_doc.content_hash, h1);
        assert_eq!(std::fs::read_to_string(&abs).unwrap(), v1);

        let after_snaps = list_snapshots_impl(&vault.ws, rel).unwrap();
        let pre_conflict = after_snaps
            .iter()
            .find(|s| s.reason == SnapshotReason::PreConflict)
            .expect("restore should capture pre_conflict snapshot of overwritten content");
        let saved_v2 = vault
            .ws
            .snapshots
            .read_snapshot_content(rel, &pre_conflict.snapshot_id)
            .unwrap();
        assert_eq!(saved_v2, v2);
    }

    #[test]
    fn test_delete_note_creates_pre_delete_snapshot() {
        let vault = TestSnapVault::new();
        let rel = "Notes/Doomed.md";
        let abs = vault.ws.root.join(rel);
        let content = "# Doomed\nKeep me in snapshots.\n";
        let hash = atomic_write_lf(&abs, content).unwrap();
        vault
            .ws
            .db
            .upsert_page(
                rel,
                1000,
                content.len() as i64,
                &hash,
                &parse_note_content(rel, content),
                false,
            )
            .unwrap();

        delete_note_impl(&vault.ws, rel).unwrap();
        assert!(!abs.exists());
        assert!(!vault.ws.db.get_indexed_mtimes().unwrap().contains_key(rel));

        let snaps = list_snapshots_impl(&vault.ws, rel).unwrap();
        assert_eq!(snaps.len(), 1);
        assert_eq!(snaps[0].reason, SnapshotReason::PreDelete);
        let restored = vault
            .ws
            .snapshots
            .read_snapshot_content(rel, &snaps[0].snapshot_id)
            .unwrap();
        assert_eq!(restored, content);

        // delete_folder captures PreDelete for unignored notes and skips .nyatatignore files
        std::fs::write(vault.ws.root.join(".nyatatignore"), "Folder/Ignored.md\n").unwrap();
        atomic_write_lf(&vault.ws.root.join("Folder/One.md"), "# One\n").unwrap();
        atomic_write_lf(&vault.ws.root.join("Folder/Ignored.md"), "# Secret\n").unwrap();
        delete_folder_impl(&vault.ws, "Folder").unwrap();
        assert!(!vault.ws.root.join("Folder").exists());

        let one_snaps = list_snapshots_impl(&vault.ws, "Folder/One.md").unwrap();
        assert_eq!(one_snaps.len(), 1);
        assert_eq!(one_snaps[0].reason, SnapshotReason::PreDelete);
        assert!(list_snapshots_impl(&vault.ws, "Folder/Ignored.md")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn test_save_note_periodic_pre_ai_and_nyatatignore_hooks() {
        let vault = TestSnapVault::new();
        let rel = "Notes/Auto.md";
        let abs = vault.ws.root.join(rel);
        let h0 = atomic_write_lf(&abs, "v0\n").unwrap();

        // 1. Missing snapshot -> Periodic created
        let s1 = save_note_impl(&vault.ws, rel, &h0, None, Some("v1\n"), None, None).unwrap();
        let snaps1 = list_snapshots_impl(&vault.ws, rel).unwrap();
        assert_eq!(snaps1.len(), 1);
        assert_eq!(snaps1[0].reason, SnapshotReason::Periodic);

        // 2. Recent snapshot (<= 5m) -> no new Periodic created
        let s2 = save_note_impl(
            &vault.ws,
            rel,
            &s1.content_hash,
            None,
            Some("v2\n"),
            None,
            None,
        )
        .unwrap();
        assert_eq!(list_snapshots_impl(&vault.ws, rel).unwrap().len(), 1);

        // 3. Age snapshot > 300s by renaming to older timestamp -> next save creates Periodic
        let root16 = &sha256_hex(&vault.ws.root.to_string_lossy())[..16];
        let file16 = &sha256_hex(rel)[..16];
        let snap_dir = vault
            .base
            .join("cache")
            .join("snapshots")
            .join(root16)
            .join(file16);
        let old_ts = (Utc::now() - Duration::seconds(305)).timestamp_millis();
        std::fs::rename(
            snap_dir.join(format!("{}.md.zst", snaps1[0].snapshot_id)),
            snap_dir.join(format!("{old_ts}-periodic.md.zst")),
        )
        .unwrap();

        let s3 = save_note_impl(
            &vault.ws,
            rel,
            &s2.content_hash,
            None,
            Some("v3\n"),
            None,
            None,
        )
        .unwrap();
        assert_eq!(list_snapshots_impl(&vault.ws, rel).unwrap().len(), 2);

        // 4. Explicit PreAi creates snapshot unconditionally
        let _s4 = save_note_impl(
            &vault.ws,
            rel,
            &s3.content_hash,
            None,
            Some("v4\n"),
            None,
            Some(SnapshotReason::PreAi),
        )
        .unwrap();
        let snaps4 = list_snapshots_impl(&vault.ws, rel).unwrap();
        assert_eq!(snaps4.len(), 3);
        assert_eq!(snaps4[0].reason, SnapshotReason::PreAi);

        // 5. Ignored path never creates snapshots
        std::fs::write(vault.ws.root.join(".nyatatignore"), "Private/\n").unwrap();
        let priv_rel = "Private/Secret.md";
        let priv_h = atomic_write_lf(&vault.ws.root.join(priv_rel), "secret 1\n").unwrap();
        save_note_impl(
            &vault.ws,
            priv_rel,
            &priv_h,
            None,
            Some("secret 2\n"),
            None,
            Some(SnapshotReason::PreAi),
        )
        .unwrap();
        assert!(list_snapshots_impl(&vault.ws, priv_rel).unwrap().is_empty());
    }

    fn crc32(data: &[u8]) -> u32 {
        let mut crc = 0xFFFF_FFFFu32;
        for &byte in data {
            crc ^= u32::from(byte);
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
            }
        }
        !crc
    }

    fn build_stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (name, data) in entries {
            let name_bytes = name.as_bytes();
            let crc = crc32(data);
            let size = data.len() as u32;
            let offset = out.len() as u32;

            // Local file header (30 bytes + name)
            out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
            out.extend_from_slice(&20u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // stored
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&crc.to_le_bytes());
            out.extend_from_slice(&size.to_le_bytes());
            out.extend_from_slice(&size.to_le_bytes());
            out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(name_bytes);
            out.extend_from_slice(data);

            // Central directory header (46 bytes + name)
            central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&crc.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&offset.to_le_bytes());
            central.extend_from_slice(name_bytes);
        }
        let cd_offset = out.len() as u32;
        let cd_size = central.len() as u32;
        out.extend_from_slice(&central);

        // End of central directory
        out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    #[test]
    fn test_import_notion_zip_impl_delegates_to_core_importer() {
        let vault = TestSnapVault::new();
        let zip_path = vault.base.join("export.zip");
        let zip_bytes = build_stored_zip(&[(
            "Welcome 0123456789abcdef0123456789abcdef.md",
            b"# Welcome from Notion\nImported cleanly.\n",
        )]);
        std::fs::write(&zip_path, zip_bytes).unwrap();

        let summary = import_notion_zip_impl(&vault.ws, &zip_path, "Imported").unwrap();
        assert_eq!(summary.imported_pages, 1);
        assert!(vault.ws.root.join("Imported/Welcome.md").exists());
        assert!(matches!(
            import_notion_zip_impl(&vault.ws, &vault.base.join("missing.zip"), "Imported"),
            Err(AppError::NotFound(_))
        ));
    }
}
