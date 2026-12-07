use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use nyatat_core::db::IndexDb;
use nyatat_core::error::AppError;
use nyatat_core::fs_ops::atomic_write_lf;
use nyatat_core::models::{DiffLineKind, SnapshotReason};
use nyatat_lib::ai::validate_endpoint_for_local_lock;
use nyatat_lib::commands::ai::build_ask_workspace_context;
use nyatat_lib::commands::notes::{
    create_note_impl, read_note_impl, rename_note_impl, save_note_impl,
};
use nyatat_lib::commands::search::{
    get_backlinks_impl, resolve_wikilink_impl, search_notes_impl, ResolvedWikilink,
};
use nyatat_lib::commands::snapshots::{
    diff_snapshot_impl, list_snapshots_impl, restore_snapshot_impl,
};
use nyatat_lib::commands::workspace::rebuild_index_impl;
use nyatat_lib::state::{canonical_workspace_root, WorkspaceState};

static PHASE2_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempIntegrationVault {
    base: PathBuf,
    ws: WorkspaceState,
}

impl TempIntegrationVault {
    fn new() -> Self {
        let seq = PHASE2_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let base = std::env::temp_dir().join(format!(
            "nyatat-phase2-int-{}-{}",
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

impl Drop for TempIntegrationVault {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

#[test]
fn scenario_6_rename_note_rewrites_wikilinks_and_updates_backlinks() {
    let vault = TempIntegrationVault::new();

    let a_doc = create_note_impl(&vault.ws, "", "A", None).unwrap();
    save_note_impl(
        &vault.ws,
        "A.md",
        &a_doc.content_hash,
        None,
        Some("# A\nTarget note body.\n"),
        None,
        None,
    )
    .unwrap();

    let b_doc = create_note_impl(&vault.ws, "", "B", None).unwrap();
    save_note_impl(
        &vault.ws,
        "B.md",
        &b_doc.content_hash,
        None,
        Some("# B\nReferensi ke [[A|Alias#Bab1]] di sini.\n"),
        None,
        None,
    )
    .unwrap();

    let renamed = rename_note_impl(&vault.ws, "A.md", "A-Baru.md").unwrap();
    assert_eq!(renamed.new_rel_path, "A-Baru.md");
    assert_eq!(renamed.updated_links, 1);

    let b_after = read_note_impl(&vault.ws, "B.md").unwrap();
    assert_eq!(
        b_after.raw_content,
        "# B\nReferensi ke [[A-Baru|Alias#Bab1]] di sini.\n"
    );

    let resolved = resolve_wikilink_impl(&vault.ws, "A-Baru").unwrap();
    assert_eq!(
        resolved,
        Some(ResolvedWikilink {
            rel_path: "A-Baru.md".to_string()
        })
    );
    assert_eq!(resolve_wikilink_impl(&vault.ws, "A").unwrap(), None);

    let a_baru = read_note_impl(&vault.ws, "A-Baru.md").unwrap();
    let backlinks = get_backlinks_impl(&vault.ws, &a_baru.id).unwrap();
    assert_eq!(backlinks.len(), 1);
    assert_eq!(backlinks[0].source_rel_path, "B.md");
    assert_eq!(
        backlinks[0].context_line,
        "Referensi ke [[A-Baru|Alias#Bab1]] di sini."
    );
}

#[test]
fn scenario_16_nyatatignore_and_local_only_lock_enforcement() {
    let vault = TempIntegrationVault::new();

    std::fs::write(vault.ws.root.join(".nyatatignore"), "Private/\n").unwrap();
    atomic_write_lf(
        &vault.ws.root.join("Private/Secret.md"),
        "# Secret\nRAHASIA_TOKEN_PHASE2\n",
    )
    .unwrap();
    atomic_write_lf(
        &vault.ws.root.join("Notes/Public.md"),
        "# Public\nPUBLIK_ROADMAP_PHASE2\n",
    )
    .unwrap();

    let rebuild = rebuild_index_impl(&vault.ws).unwrap();
    assert_eq!(rebuild.total_pages, 1);

    let secret_hits = search_notes_impl(&vault.ws, "RAHASIA_TOKEN_PHASE2", None, None, None).unwrap();
    assert!(secret_hits.is_empty());

    let public_hits = search_notes_impl(&vault.ws, "PUBLIK_ROADMAP_PHASE2", None, None, None).unwrap();
    assert_eq!(public_hits.len(), 1);
    assert_eq!(public_hits[0].rel_path, "Notes/Public.md");

    let ask_err = build_ask_workspace_context(
        &vault.ws,
        "Apa isi rahasia?",
        &["Private/Secret.md".to_string()],
        true,
    )
    .unwrap_err();
    assert!(
        matches!(ask_err, AppError::IgnoredPath(_)),
        "Expected AppError::IgnoredPath, got {ask_err:?}"
    );

    let net_err =
        validate_endpoint_for_local_lock("https://api.openai.com/v1", true).unwrap_err();
    assert!(
        matches!(net_err, AppError::NetworkBlocked(_)),
        "Expected AppError::NetworkBlocked, got {net_err:?}"
    );

    assert!(validate_endpoint_for_local_lock("http://127.0.0.1:11434", true).is_ok());
}

#[test]
fn scenario_18_zstd_snapshots_diff_and_restore_with_pre_conflict() {
    let vault = TempIntegrationVault::new();
    let rel = "Note.md";
    let v1 = "# Note\nBaris versi satu\n";
    let v2 = "# Note\nBaris versi dua dari AI\n";

    let created = create_note_impl(&vault.ws, "", "Note", None).unwrap();
    let saved_v1 = save_note_impl(
        &vault.ws,
        rel,
        &created.content_hash,
        None,
        Some(v1),
        None,
        None,
    )
    .unwrap();

    let saved_v2 = save_note_impl(
        &vault.ws,
        rel,
        &saved_v1.content_hash,
        None,
        Some(v2),
        None,
        Some(SnapshotReason::PreAi),
    )
    .unwrap();

    let snaps = list_snapshots_impl(&vault.ws, rel).unwrap();
    let pre_ai = snaps
        .iter()
        .find(|s| s.reason == SnapshotReason::PreAi)
        .expect("Expected PreAi snapshot of v1");

    let diff = diff_snapshot_impl(&vault.ws, rel, &pre_ai.snapshot_id).unwrap();
    assert!(diff
        .lines
        .iter()
        .any(|l| l.kind == DiffLineKind::Delete && l.text == "Baris versi satu"));
    assert!(diff
        .lines
        .iter()
        .any(|l| l.kind == DiffLineKind::Insert && l.text == "Baris versi dua dari AI"));

    let restored =
        restore_snapshot_impl(&vault.ws, rel, &pre_ai.snapshot_id, &saved_v2.content_hash)
            .unwrap();
    assert_eq!(restored.raw_content, v1);
    assert_eq!(std::fs::read_to_string(vault.ws.root.join(rel)).unwrap(), v1);

    let after_snaps = list_snapshots_impl(&vault.ws, rel).unwrap();
    let pre_conflict = after_snaps
        .iter()
        .find(|s| s.reason == SnapshotReason::PreConflict)
        .expect("Expected PreConflict snapshot of v2");
    let preserved_v2 = vault
        .ws
        .snapshots
        .read_snapshot_content(rel, &pre_conflict.snapshot_id)
        .unwrap();
    assert_eq!(preserved_v2, v2);
}
