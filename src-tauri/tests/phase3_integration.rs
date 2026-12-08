use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;

use notify_debouncer_mini::{DebouncedEvent, DebouncedEventBatch, DebouncedEventKind};
use nyatat_core::db::IndexDb;
use nyatat_core::fs_ops::{atomic_write_lf, scan_workspace_tree, sha256_bytes_hex, sha256_hex};
use nyatat_core::models::Priority;
use nyatat_core::parser::parse_note_content;
use nyatat_lib::commands::notes::{create_note_impl, read_note_impl, save_note_impl};
use nyatat_lib::commands::search::{get_backlinks_impl, search_notes_impl};
use nyatat_lib::commands::snapshots::import_notion_zip_impl;
use nyatat_lib::state::{canonical_workspace_root, flatten_tree_files, WorkspaceState};
use nyatat_lib::watcher::{process_debounced_batch, FileChangedEvent};

static PHASE3_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempPhase3Vault {
    base: PathBuf,
    cache_dir: PathBuf,
    ws: WorkspaceState,
}

impl TempPhase3Vault {
    fn new() -> Self {
        let seq = PHASE3_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let base = std::env::temp_dir().join(format!(
            "nyatat-phase3-int-{}-{}",
            std::process::id(),
            seq
        ));
        let vault_dir = base.join("vault");
        let cache_dir = base.join("cache");
        std::fs::create_dir_all(&vault_dir).unwrap();
        let (db, _) = IndexDb::open_or_recover(&cache_dir.join("index.db")).unwrap();
        let canon = canonical_workspace_root(&vault_dir).unwrap();
        let ws = WorkspaceState::new(canon, Arc::new(db), &cache_dir);
        Self {
            base,
            cache_dir,
            ws,
        }
    }
}

impl Drop for TempPhase3Vault {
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
        out.extend_from_slice(&0u16.to_le_bytes()); // compression: stored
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
fn scenario_10_watcher_self_write_suppression_vs_external_edit() {
    let vault = TempPhase3Vault::new();
    let rel_path = "Notes/SyncNote.md";
    let abs_path = vault.ws.root.join(rel_path);

    // Create and save via Nyatat IPC implementation (records self_writes with content hash).
    let created = create_note_impl(&vault.ws, "Notes", "SyncNote", None).unwrap();
    let v1 = "# SyncNote\nSaved by Nyatat v1\n";
    let saved = save_note_impl(
        &vault.ws,
        rel_path,
        &created.content_hash,
        None,
        Some(v1),
        None,
        None,
    )
    .unwrap();

    // Matching hash within the TTL window must classify as "self".
    assert_eq!(
        vault.ws.classify_file_change(rel_path, &saved.content_hash),
        "self"
    );

    let mut known = seed_known_files(&vault.ws);
    let mut changed_events = Vec::new();
    let mut deleted_events = Vec::new();
    let mut tree_events = Vec::new();

    process_debounced_batch(
        &vault.ws,
        &mut known,
        DebouncedEventBatch::Events(vec![DebouncedEvent::new(
            abs_path.clone(),
            DebouncedEventKind::Any,
        )]),
        |e| changed_events.push(e),
        |e| deleted_events.push(e),
        |t| tree_events.push(t),
    );

    assert_eq!(
        changed_events,
        vec![FileChangedEvent {
            rel_path: rel_path.to_string(),
            new_hash: saved.content_hash.clone(),
            source: "self".to_string(),
        }]
    );
    assert!(deleted_events.is_empty());

    // Subsequent external disk edit within the self-write TTL window with a different hash
    // must NOT be suppressed — it must classify as "external" and re-index IndexDb.
    let v2 = "# SyncNote\nExternal edit S10_EXTERNAL_TOKEN\n";
    let ext_hash = atomic_write_lf(&abs_path, v2).unwrap();
    assert_ne!(ext_hash, saved.content_hash);
    assert_eq!(vault.ws.classify_file_change(rel_path, &ext_hash), "external");

    changed_events.clear();
    process_debounced_batch(
        &vault.ws,
        &mut known,
        DebouncedEventBatch::Events(vec![DebouncedEvent::new(
            abs_path,
            DebouncedEventKind::Any,
        )]),
        |e| changed_events.push(e),
        |e| deleted_events.push(e),
        |t| tree_events.push(t),
    );

    assert_eq!(
        changed_events,
        vec![FileChangedEvent {
            rel_path: rel_path.to_string(),
            new_hash: ext_hash.clone(),
            source: "external".to_string(),
        }]
    );
    assert!(deleted_events.is_empty());

    let hits = search_notes_impl(&vault.ws, "S10_EXTERNAL_TOKEN", None, None, None).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].rel_path, rel_path);

    let on_disk = read_note_impl(&vault.ws, rel_path).unwrap();
    assert_eq!(on_disk.content_hash, ext_hash);
    assert_eq!(on_disk.raw_content, v2);
}

#[test]
fn scenario_12_concurrent_index_db_wal_reads_writes_and_backlinks() {
    let vault = TempPhase3Vault::new();
    let db_path = vault.cache_dir.join("index.db");

    // Two separate IndexDb connections pointing at the same SQLite WAL database
    // (simulating the Tauri app process and `nyatat-mcp` running concurrently).
    let (db_app_raw, recovered_1) = IndexDb::open_or_recover(&db_path).unwrap();
    assert!(!recovered_1);
    let (db_mcp_raw, recovered_2) = IndexDb::open_or_recover(&db_path).unwrap();
    assert!(!recovered_2);

    let db_app = Arc::new(db_app_raw);
    let db_mcp = Arc::new(db_mcp_raw);

    let target_rel = "Target.md";
    let target_body = "---\nid: target-wal-id\n---\n# Target\nShared hub page.\n";
    let target_id = db_app
        .upsert_page(
            target_rel,
            1_000,
            target_body.len() as i64,
            &sha256_hex(target_body),
            &parse_note_content(target_rel, target_body),
            false,
        )
        .unwrap();
    assert_eq!(target_id, "target-wal-id");

    const WRITES_PER_CONN: usize = 20;

    let db_app_w = Arc::clone(&db_app);
    let app_writer = thread::spawn(move || {
        for i in 0..WRITES_PER_CONN {
            let rel = format!("AppNotes/App-{i}.md");
            let raw = format!(
                "---\nstatus: To Do\n---\n# App Note {i}\nLinking to [[Target]] on iteration {i}.\n"
            );
            db_app_w
                .upsert_page(
                    &rel,
                    2_000 + i as i64,
                    raw.len() as i64,
                    &sha256_hex(&raw),
                    &parse_note_content(&rel, &raw),
                    false,
                )
                .expect("app writer upsert_page failed without SQLITE_BUSY");

            // Also re-upsert Target.md periodically to ensure backlink resolution survives concurrent saves.
            if i % 5 == 0 {
                let refreshed = format!(
                    "---\nid: target-wal-id\n---\n# Target\nShared hub page rev {i}.\n"
                );
                db_app_w
                    .upsert_page(
                        "Target.md",
                        3_000 + i as i64,
                        refreshed.len() as i64,
                        &sha256_hex(&refreshed),
                        &parse_note_content("Target.md", &refreshed),
                        false,
                    )
                    .expect("app writer target refresh failed");
            }
        }
    });

    let db_mcp_w = Arc::clone(&db_mcp);
    let mcp_writer = thread::spawn(move || {
        for i in 0..WRITES_PER_CONN {
            let rel = format!("McpNotes/Mcp-{i}.md");
            let raw = format!(
                "---\nstatus: In Progress\n---\n# MCP Note {i}\nExternal agent links [[Target]] step {i}.\n"
            );
            db_mcp_w
                .upsert_page(
                    &rel,
                    4_000 + i as i64,
                    raw.len() as i64,
                    &sha256_hex(&raw),
                    &parse_note_content(&rel, &raw),
                    false,
                )
                .expect("mcp writer upsert_page failed without SQLITE_BUSY");
        }
    });

    let db_app_r = Arc::clone(&db_app);
    let app_reader = thread::spawn(move || {
        for _ in 0..30 {
            let _ = db_app_r
                .search_notes("Target", None, None, 50)
                .expect("app reader search_notes failed");
            let _ = db_app_r
                .list_all_tasks()
                .expect("app reader list_all_tasks failed");
            let _ = db_app_r
                .get_backlinks("target-wal-id")
                .expect("app reader get_backlinks failed");
        }
    });

    let db_mcp_r = Arc::clone(&db_mcp);
    let mcp_reader = thread::spawn(move || {
        for _ in 0..30 {
            let _ = db_mcp_r
                .search_notes("External", None, None, 50)
                .expect("mcp reader search_notes failed");
            let resolved = db_mcp_r
                .resolve_wikilink("Target")
                .expect("mcp reader resolve_wikilink failed");
            assert_eq!(resolved.as_deref(), Some("Target.md"));
            let _ = db_mcp_r
                .get_backlinks("target-wal-id")
                .expect("mcp reader get_backlinks failed");
        }
    });

    app_writer.join().unwrap();
    mcp_writer.join().unwrap();
    app_reader.join().unwrap();
    mcp_reader.join().unwrap();

    // Both connections must see all 40 linker pages + Target.md with zero lost backlinks.
    let mtimes_app = db_app.get_indexed_mtimes().unwrap();
    let mtimes_mcp = db_mcp.get_indexed_mtimes().unwrap();
    assert_eq!(mtimes_app.len(), WRITES_PER_CONN * 2 + 1);
    assert_eq!(mtimes_mcp.len(), WRITES_PER_CONN * 2 + 1);

    let backlinks_app = db_app.get_backlinks("target-wal-id").unwrap();
    let backlinks_mcp = db_mcp.get_backlinks("target-wal-id").unwrap();
    assert_eq!(backlinks_app.len(), WRITES_PER_CONN * 2);
    assert_eq!(backlinks_mcp.len(), WRITES_PER_CONN * 2);
}

#[test]
fn scenario_19_notion_zip_importer_end_to_end() {
    let vault = TempPhase3Vault::new();
    let image_bytes = b"\x89PNG\r\n\x1a\nnotion-arch-diagram-bytes";
    let image_hash16 = &sha256_bytes_hex(image_bytes)[..16];

    let home_md = concat!(
        "# Home\n\n",
        "Review [Architecture](Engineering%201234567890abcdef1234567890abcdef/Architecture%2099998888777766665555444433332222.md#Design).\n",
        "Check [Roadmap DB](Roadmap%20fedcba9876543210fedcba9876543210.csv).\n\n",
        "![Architecture Diagram](diagram%2011223344556677889900aabbccddeeff.png)\n"
    );
    let arch_md = "# Architecture\n\n## Design\nToken: NOTION_ARCH_SEARCH_S19\n";
    let roadmap_csv = "\u{FEFF}Name,Status,Due,Priority,Tags\r\nLaunch Phase 3,To Do,2026-12-30,High,\"release, mcp\"\r\nPolish Docs,Done,2026-12-28,Low,docs\r\n";

    let zip_path = vault.base.join("notion-export.zip");
    let zip_bytes = build_stored_zip(&[
        ("Home aaaabbbbccccddddeeeeffff00001111.md", home_md.as_bytes()),
        (
            "Engineering 1234567890abcdef1234567890abcdef/Architecture 99998888777766665555444433332222.md",
            arch_md.as_bytes(),
        ),
        (
            "Roadmap fedcba9876543210fedcba9876543210.csv",
            roadmap_csv.as_bytes(),
        ),
        (
            "diagram 11223344556677889900aabbccddeeff.png",
            image_bytes,
        ),
    ]);
    std::fs::write(&zip_path, zip_bytes).unwrap();

    let summary = import_notion_zip_impl(&vault.ws, &zip_path, "NotionImport").unwrap();
    assert_eq!(summary.imported_databases, 1);
    assert_eq!(summary.imported_assets, 1);
    assert_eq!(summary.imported_pages, 4);
    assert_eq!(summary.rewritten_links, 3);
    assert!(summary.warnings.is_empty(), "unexpected warnings: {:?}", summary.warnings);

    // Asset extracted to assets/<hash16>.png
    let asset_path = vault.ws.root.join(format!("assets/{image_hash16}.png"));
    assert_eq!(std::fs::read(&asset_path).unwrap(), image_bytes);

    // Markdown links rewritten to [[Wiki-links]] and relative asset path
    let home_out = read_note_impl(&vault.ws, "NotionImport/Home.md").unwrap();
    assert!(
        home_out.raw_content.contains("[[Architecture#Design]]"),
        "expected [[Architecture#Design]] in {}",
        home_out.raw_content
    );
    assert!(
        home_out
            .raw_content
            .contains("[[Roadmap|Roadmap DB]]"),
        "expected [[Roadmap|Roadmap DB]] in {}",
        home_out.raw_content
    );
    assert!(
        home_out
            .raw_content
            .contains(&format!("![Architecture Diagram](../assets/{image_hash16}.png)")),
        "expected asset link in {}",
        home_out.raw_content
    );

    // CSV database converted to frontmatter-backed notes and indexed
    let launch_note = read_note_impl(&vault.ws, "NotionImport/Roadmap/Launch Phase 3.md").unwrap();
    assert!(launch_note.has_frontmatter);
    assert_eq!(
        launch_note.frontmatter.get("status").and_then(|v| v.as_str()),
        Some("To Do")
    );
    assert_eq!(
        launch_note.frontmatter.get("due_date").and_then(|v| v.as_str()),
        Some("2026-12-30")
    );
    assert_eq!(
        launch_note.frontmatter.get("priority").and_then(|v| v.as_str()),
        Some("High")
    );

    // Searchable via search_notes_impl and tasks/backlinks indexed in SQLite
    let arch_hits = search_notes_impl(&vault.ws, "NOTION_ARCH_SEARCH_S19", None, None, None).unwrap();
    assert_eq!(arch_hits.len(), 1);
    assert_eq!(arch_hits[0].rel_path, "NotionImport/Engineering/Architecture.md");

    let csv_hits = search_notes_impl(&vault.ws, "Launch Phase 3", None, None, None).unwrap();
    assert!(csv_hits
        .iter()
        .any(|h| h.rel_path == "NotionImport/Roadmap/Launch Phase 3.md"));

    let tasks = vault.ws.db.list_all_tasks().unwrap();
    let launch_task = tasks
        .iter()
        .find(|t| t.rel_path == "NotionImport/Roadmap/Launch Phase 3.md")
        .expect("Launch Phase 3 indexed as task");
    assert_eq!(launch_task.priority, Some(Priority::High));
    assert_eq!(launch_task.tags, vec!["release", "mcp"]);

    let arch_doc = read_note_impl(&vault.ws, "NotionImport/Engineering/Architecture.md").unwrap();
    let backlinks = get_backlinks_impl(&vault.ws, &arch_doc.id).unwrap();
    assert!(backlinks
        .iter()
        .any(|b| b.source_rel_path == "NotionImport/Home.md"));
}
