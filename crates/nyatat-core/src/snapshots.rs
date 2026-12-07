use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::SystemTime;

use chrono::{DateTime, SecondsFormat, Utc};
use similar::{ChangeTag, TextDiff};

use crate::error::AppError;
use crate::fs_ops::{atomic_write_bytes, normalize_lf_and_strip_bom, sha256_hex, validate_rel_path};
use crate::models::{DiffLine, DiffLineKind, SnapshotDiff, SnapshotEntry, SnapshotReason};

/// Default maximum number of snapshots retained per file.
pub const DEFAULT_MAX_SNAPSHOTS_PER_FILE: usize = 30;

/// Default maximum total compressed snapshot bytes retained per workspace (100 MB).
pub const DEFAULT_MAX_SNAPSHOT_TOTAL_BYTES: u64 = 100 * 1024 * 1024;

const SNAPSHOT_ZSTD_LEVEL: i32 = 3;
const SNAPSHOT_EXT: &str = ".md.zst";

static LAST_TS_MS: AtomicI64 = AtomicI64::new(0);

fn next_monotonic_ts_ms() -> i64 {
    let now_ms = Utc::now().timestamp_millis().max(0);
    let mut prev = LAST_TS_MS.load(Ordering::Relaxed);
    loop {
        let next = now_ms.max(prev.saturating_add(1));
        match LAST_TS_MS.compare_exchange_weak(prev, next, Ordering::SeqCst, Ordering::Relaxed) {
            Ok(_) => return next,
            Err(actual) => prev = actual,
        }
    }
}

fn reason_slug(reason: SnapshotReason) -> &'static str {
    match reason {
        SnapshotReason::Periodic => "periodic",
        SnapshotReason::PreConflict => "pre_conflict",
        SnapshotReason::PreAi => "pre_ai",
        SnapshotReason::PreDelete => "pre_delete",
    }
}

fn parse_reason_slug(slug: &str) -> Option<SnapshotReason> {
    match slug {
        "periodic" => Some(SnapshotReason::Periodic),
        "pre_conflict" => Some(SnapshotReason::PreConflict),
        "pre_ai" => Some(SnapshotReason::PreAi),
        "pre_delete" => Some(SnapshotReason::PreDelete),
        _ => None,
    }
}

fn format_utc_millis(ts_ms: i64) -> String {
    DateTime::from_timestamp_millis(ts_ms)
        .unwrap_or_else(Utc::now)
        .to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn validate_snapshot_id(snapshot_id: &str) -> Result<(), AppError> {
    if snapshot_id.is_empty()
        || snapshot_id == "."
        || snapshot_id.contains('/')
        || snapshot_id.contains('\\')
        || snapshot_id.contains("..")
        || snapshot_id.contains('\0')
    {
        return Err(AppError::InvalidPath(format!(
            "Invalid snapshot id: {snapshot_id}"
        )));
    }
    let mut comps = Path::new(snapshot_id).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(()),
        _ => Err(AppError::InvalidPath(format!(
            "Invalid snapshot id: {snapshot_id}"
        ))),
    }
}

fn parse_snapshot_stem(stem: &str) -> Option<(i64, SnapshotReason)> {
    let (ts_part, rest) = stem.split_once('-')?;
    let ts_ms = ts_part.parse::<i64>().ok()?;
    let reason_part = rest.rsplit_once('-').map(|(_, r)| r).unwrap_or(rest);
    let reason = parse_reason_slug(reason_part)?;
    Some((ts_ms, reason))
}

#[derive(Debug, Clone)]
struct SnapshotFileRecord {
    path: PathBuf,
    ts_ms: Option<i64>,
    mtime: SystemTime,
    size_bytes: u64,
}

fn read_snapshot_records(dir: &Path) -> Result<Vec<SnapshotFileRecord>, AppError> {
    let mut records = Vec::new();
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(records),
        Err(e) => return Err(AppError::IoError(e.to_string())),
    };

    for item in entries {
        let entry = item.map_err(|e| AppError::IoError(e.to_string()))?;
        let path = entry.path();
        let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some(stem) = file_name.strip_suffix(SNAPSHOT_EXT) else {
            continue;
        };
        let meta = entry
            .metadata()
            .map_err(|e| AppError::IoError(e.to_string()))?;
        if !meta.is_file() {
            continue;
        }
        let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let ts_ms = parse_snapshot_stem(stem).map(|(ts, _)| ts);
        records.push(SnapshotFileRecord {
            path,
            ts_ms,
            mtime,
            size_bytes: meta.len(),
        });
    }
    Ok(records)
}

/// Manages zstd-compressed local note snapshots with per-file and workspace-wide LRU pruning.
#[derive(Debug, Clone)]
pub struct SnapshotStore {
    cache_root: PathBuf,
    workspace_root: PathBuf,
    max_per_file: usize,
    max_total_bytes: u64,
}

impl SnapshotStore {
    /// Creates a `SnapshotStore` with default limits (30 per file, 100 MB workspace total).
    pub fn new(cache_root: &Path, workspace_root: &Path) -> Self {
        Self::with_limits(
            cache_root,
            workspace_root,
            DEFAULT_MAX_SNAPSHOTS_PER_FILE,
            DEFAULT_MAX_SNAPSHOT_TOTAL_BYTES,
        )
    }

    /// Creates a `SnapshotStore` with explicit per-file count and workspace byte limits.
    pub fn with_limits(
        cache_root: &Path,
        workspace_root: &Path,
        max_per_file: usize,
        max_total_bytes: u64,
    ) -> Self {
        Self {
            cache_root: cache_root.to_path_buf(),
            workspace_root: workspace_root.to_path_buf(),
            max_per_file,
            max_total_bytes,
        }
    }

    fn workspace_snapshots_dir(&self) -> PathBuf {
        let root_str = dunce::canonicalize(&self.workspace_root)
            .unwrap_or_else(|_| self.workspace_root.clone())
            .to_string_lossy()
            .into_owned();
        let root16 = &sha256_hex(&root_str)[..16];
        self.cache_root.join("snapshots").join(root16)
    }

    fn file_snapshots_dir(&self, rel_path: &str) -> Result<PathBuf, AppError> {
        validate_rel_path(rel_path)?;
        let file16 = &sha256_hex(rel_path)[..16];
        Ok(self.workspace_snapshots_dir().join(file16))
    }

    /// Compresses and atomically stores a snapshot for `rel_path`, then enforces retention limits.
    pub fn create_snapshot(
        &self,
        rel_path: &str,
        content: &str,
        reason: SnapshotReason,
    ) -> Result<SnapshotEntry, AppError> {
        let file_dir = self.file_snapshots_dir(rel_path)?;
        let normalized = normalize_lf_and_strip_bom(content.as_bytes())?;
        let compressed = zstd::stream::encode_all(normalized.as_bytes(), SNAPSHOT_ZSTD_LEVEL)
            .map_err(|e| AppError::IoError(format!("Failed to compress snapshot: {e}")))?;

        let slug = reason_slug(reason);
        let mut ts_ms = next_monotonic_ts_ms();
        let (snapshot_id, target) = loop {
            let candidate_id = format!("{ts_ms}-{slug}");
            let candidate_path = file_dir.join(format!("{candidate_id}{SNAPSHOT_EXT}"));
            if !candidate_path.exists() {
                break (candidate_id, candidate_path);
            }
            ts_ms = ts_ms.saturating_add(1).max(next_monotonic_ts_ms());
        };

        atomic_write_bytes(&target, &compressed)?;
        let size_bytes = std::fs::metadata(&target)
            .map(|m| m.len())
            .unwrap_or(compressed.len() as u64);

        self.prune()?;

        Ok(SnapshotEntry {
            snapshot_id,
            created_at: format_utc_millis(ts_ms),
            reason,
            size_bytes,
        })
    }

    /// Lists stored snapshots for `rel_path`, sorted newest-first.
    pub fn list_snapshots(&self, rel_path: &str) -> Result<Vec<SnapshotEntry>, AppError> {
        let file_dir = self.file_snapshots_dir(rel_path)?;
        let records = read_snapshot_records(&file_dir)?;
        let mut parsed: Vec<(i64, SnapshotEntry)> = Vec::new();

        for rec in records {
            let Some(file_name) = rec.path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let Some(stem) = file_name.strip_suffix(SNAPSHOT_EXT) else {
                continue;
            };
            let Some((ts_ms, reason)) = parse_snapshot_stem(stem) else {
                continue;
            };
            parsed.push((
                ts_ms,
                SnapshotEntry {
                    snapshot_id: stem.to_string(),
                    created_at: format_utc_millis(ts_ms),
                    reason,
                    size_bytes: rec.size_bytes,
                },
            ));
        }

        parsed.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| b.1.snapshot_id.cmp(&a.1.snapshot_id))
        });

        Ok(parsed.into_iter().map(|(_, entry)| entry).collect())
    }

    /// Reads and decompresses a stored snapshot's UTF-8 content.
    pub fn read_snapshot_content(
        &self,
        rel_path: &str,
        snapshot_id: &str,
    ) -> Result<String, AppError> {
        let file_dir = self.file_snapshots_dir(rel_path)?;
        validate_snapshot_id(snapshot_id)?;
        let path = file_dir.join(format!("{snapshot_id}{SNAPSHOT_EXT}"));

        let compressed = match std::fs::read(&path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => {
                return Err(AppError::NotFound(format!(
                    "Snapshot not found: {snapshot_id}"
                )));
            }
            Err(e) => return Err(AppError::IoError(e.to_string())),
        };

        let raw = zstd::stream::decode_all(&compressed[..]).map_err(|e| {
            AppError::IoError(format!("Failed to decompress snapshot {snapshot_id}: {e}"))
        })?;
        String::from_utf8(raw).map_err(|e| {
            AppError::IoError(format!("Invalid UTF-8 in snapshot {snapshot_id}: {e}"))
        })
    }

    /// Computes a line-by-line diff from the stored snapshot to `current_content`.
    pub fn diff_snapshot(
        &self,
        rel_path: &str,
        snapshot_id: &str,
        current_content: &str,
    ) -> Result<SnapshotDiff, AppError> {
        let snapshot_content = self.read_snapshot_content(rel_path, snapshot_id)?;
        let normalized_current = normalize_lf_and_strip_bom(current_content.as_bytes())?;
        let diff = TextDiff::from_lines(&snapshot_content, &normalized_current);

        let lines = diff
            .iter_all_changes()
            .map(|change| {
                let kind = match change.tag() {
                    ChangeTag::Equal => DiffLineKind::Equal,
                    ChangeTag::Insert => DiffLineKind::Insert,
                    ChangeTag::Delete => DiffLineKind::Delete,
                };
                let text = change
                    .value()
                    .strip_suffix('\n')
                    .unwrap_or(change.value())
                    .trim_end_matches('\r')
                    .to_string();
                DiffLine { kind, text }
            })
            .collect();

        Ok(SnapshotDiff {
            snapshot_id: snapshot_id.to_string(),
            lines,
        })
    }

    /// Enforces `max_per_file` per note directory and `max_total_bytes` LRU across the workspace.
    pub fn prune(&self) -> Result<(), AppError> {
        let root_dir = self.workspace_snapshots_dir();
        let entries = match std::fs::read_dir(&root_dir) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(AppError::IoError(e.to_string())),
        };

        let mut all_remaining: Vec<SnapshotFileRecord> = Vec::new();

        for item in entries {
            let entry = item.map_err(|e| AppError::IoError(e.to_string()))?;
            let file_dir = entry.path();
            if !file_dir.is_dir() {
                continue;
            }

            let mut records = read_snapshot_records(&file_dir)?;
            records.sort_by(|a, b| {
                a.mtime
                    .cmp(&b.mtime)
                    .then_with(|| a.ts_ms.unwrap_or(0).cmp(&b.ts_ms.unwrap_or(0)))
                    .then_with(|| a.path.cmp(&b.path))
            });

            let excess = records.len().saturating_sub(self.max_per_file);
            for old in records.drain(..excess) {
                remove_file_if_exists(&old.path)?;
            }

            if records.is_empty() {
                let _ = std::fs::remove_dir(&file_dir);
            } else {
                all_remaining.extend(records);
            }
        }

        let mut total_bytes: u64 = all_remaining.iter().map(|r| r.size_bytes).sum();
        if total_bytes <= self.max_total_bytes {
            return Ok(());
        }

        all_remaining.sort_by(|a, b| {
            a.mtime
                .cmp(&b.mtime)
                .then_with(|| a.ts_ms.unwrap_or(0).cmp(&b.ts_ms.unwrap_or(0)))
                .then_with(|| a.path.cmp(&b.path))
        });

        for old in all_remaining {
            if total_bytes <= self.max_total_bytes {
                break;
            }
            remove_file_if_exists(&old.path)?;
            total_bytes = total_bytes.saturating_sub(old.size_bytes);
            if let Some(parent) = old.path.parent() {
                let _ = std::fs::remove_dir(parent);
            }
        }

        Ok(())
    }
}

fn remove_file_if_exists(path: &Path) -> Result<(), AppError> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(AppError::IoError(e.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use tempfile::tempdir;

    use crate::error::AppError;
    use crate::models::{DiffLineKind, SnapshotReason};
    use crate::snapshots::SnapshotStore;

    #[test]
    fn test_snapshot_create_list_diff_and_corrupt_bytes() {
        let cache = tempdir().unwrap();
        let workspace = tempdir().unwrap();
        let store = SnapshotStore::new(cache.path(), workspace.path());

        let first = store
            .create_snapshot("Notes/Alpha.md", "line one\nline two\n", SnapshotReason::Periodic)
            .unwrap();
        let second = store
            .create_snapshot(
                "Notes/Alpha.md",
                "line one\nline two edited\nline three\n",
                SnapshotReason::PreAi,
            )
            .unwrap();

        assert_eq!(first.reason, SnapshotReason::Periodic);
        assert_eq!(second.reason, SnapshotReason::PreAi);
        assert!(first.size_bytes > 0);
        assert!(second.size_bytes > 0);

        let listed = store.list_snapshots("Notes/Alpha.md").unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].snapshot_id, second.snapshot_id);
        assert_eq!(listed[1].snapshot_id, first.snapshot_id);
        assert!(listed[0].created_at >= listed[1].created_at);

        let restored = store
            .read_snapshot_content("Notes/Alpha.md", &first.snapshot_id)
            .unwrap();
        assert_eq!(restored, "line one\nline two\n");

        let diff = store
            .diff_snapshot(
                "Notes/Alpha.md",
                &first.snapshot_id,
                "line one\nline three\n",
            )
            .unwrap();
        assert_eq!(diff.snapshot_id, first.snapshot_id);
        assert!(diff
            .lines
            .iter()
            .any(|l| l.kind == DiffLineKind::Equal && l.text == "line one"));
        assert!(diff
            .lines
            .iter()
            .any(|l| l.kind == DiffLineKind::Delete && l.text == "line two"));
        assert!(diff
            .lines
            .iter()
            .any(|l| l.kind == DiffLineKind::Insert && l.text == "line three"));

        // Corrupt the .md.zst file on disk and verify read_snapshot_content returns IoError cleanly.
        let root_str = dunce::canonicalize(workspace.path())
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let root16 = &crate::fs_ops::sha256_hex(&root_str)[..16];
        let file16 = &crate::fs_ops::sha256_hex("Notes/Alpha.md")[..16];
        let snap_path = cache
            .path()
            .join("snapshots")
            .join(root16)
            .join(file16)
            .join(format!("{}.md.zst", first.snapshot_id));
        assert!(snap_path.exists());
        fs::write(&snap_path, b"not-valid-zstd-payload").unwrap();

        assert!(matches!(
            store.read_snapshot_content("Notes/Alpha.md", &first.snapshot_id),
            Err(AppError::IoError(_))
        ));

        // Invalid snapshot_id traversal must be rejected as InvalidPath.
        assert!(matches!(
            store.read_snapshot_content("Notes/Alpha.md", "../escape"),
            Err(AppError::InvalidPath(_))
        ));
    }

    #[test]
    fn test_snapshot_pruning_30_per_file_and_100mb_lru() {
        let cache = tempdir().unwrap();
        let workspace = tempdir().unwrap();

        // 1. Default 30-per-file cap: creating 35 snapshots retains only the 30 newest.
        let default_store = SnapshotStore::new(cache.path(), workspace.path());
        let mut created_ids = Vec::new();
        for i in 0..35 {
            let entry = default_store
                .create_snapshot(
                    "Notes/Cap.md",
                    &format!("version {i}\n"),
                    SnapshotReason::Periodic,
                )
                .unwrap();
            created_ids.push(entry.snapshot_id);
        }

        let listed = default_store.list_snapshots("Notes/Cap.md").unwrap();
        assert_eq!(listed.len(), 30);
        // Newest-first: index 34 down to 5 should remain; 0..5 should be pruned.
        assert_eq!(listed[0].snapshot_id, created_ids[34]);
        assert_eq!(listed[29].snapshot_id, created_ids[5]);
        for pruned_id in &created_ids[..5] {
            assert!(!listed.iter().any(|e| &e.snapshot_id == pruned_id));
        }

        // 2. Global LRU byte cap across multiple files using with_limits.
        let lru_cache = tempdir().unwrap();
        let probe_store =
            SnapshotStore::with_limits(lru_cache.path(), workspace.path(), 30, u64::MAX);
        let payload_a =
            "alpha-0123456789-abcdefghijklmnopqrstuvwxyz-ABCDEFGHIJKLMNOPQRSTUVWXYZ\n".repeat(40);
        let payload_b =
            "bravo-9876543210-zyxwvutsrqponmlkjihgfedcba-ZYXWVUTSRQPONMLKJIHGFEDCBA\n".repeat(40);
        let s1 = probe_store
            .create_snapshot("A.md", &payload_a, SnapshotReason::Periodic)
            .unwrap();
        let s2 = probe_store
            .create_snapshot("B.md", &payload_b, SnapshotReason::Periodic)
            .unwrap();
        let cap = s1.size_bytes + s2.size_bytes;

        let lru_cache2 = tempdir().unwrap();
        let lru_store = SnapshotStore::with_limits(lru_cache2.path(), workspace.path(), 30, cap);
        let a1 = lru_store
            .create_snapshot("A.md", &payload_a, SnapshotReason::Periodic)
            .unwrap();
        let b1 = lru_store
            .create_snapshot("B.md", &payload_b, SnapshotReason::Periodic)
            .unwrap();
        // Adding a 3rd snapshot exceeds cap, so the globally oldest (a1) must be pruned first.
        let c1 = lru_store
            .create_snapshot("C.md", &payload_a, SnapshotReason::PreConflict)
            .unwrap();

        let a_list = lru_store.list_snapshots("A.md").unwrap();
        let b_list = lru_store.list_snapshots("B.md").unwrap();
        let c_list = lru_store.list_snapshots("C.md").unwrap();
        assert!(
            a_list.is_empty(),
            "oldest snapshot a1 should be pruned by global LRU cap"
        );
        assert_eq!(b_list.len(), 1);
        assert_eq!(b_list[0].snapshot_id, b1.snapshot_id);
        assert_eq!(c_list.len(), 1);
        assert_eq!(c_list[0].snapshot_id, c1.snapshot_id);
        assert!(a1.size_bytes > 0);
    }

    #[test]
    fn test_snapshot_dto_serialization_and_validation() {
        let entry = crate::models::SnapshotEntry {
            snapshot_id: "1700000000000-pre_ai".to_string(),
            created_at: "2026-12-07T14:01:41.000Z".to_string(),
            reason: SnapshotReason::PreAi,
            size_bytes: 128,
        };
        let entry_json = serde_json::to_value(&entry).unwrap();
        assert_eq!(entry_json["snapshotId"], "1700000000000-pre_ai");
        assert_eq!(entry_json["createdAt"], "2026-12-07T14:01:41.000Z");
        assert_eq!(entry_json["reason"], "pre_ai");
        assert_eq!(entry_json["sizeBytes"], 128);

        let diff = crate::models::SnapshotDiff {
            snapshot_id: "1700000000000-pre_conflict".to_string(),
            lines: vec![
                crate::models::DiffLine {
                    kind: DiffLineKind::Equal,
                    text: "a".to_string(),
                },
                crate::models::DiffLine {
                    kind: DiffLineKind::Insert,
                    text: "b".to_string(),
                },
                crate::models::DiffLine {
                    kind: DiffLineKind::Delete,
                    text: "c".to_string(),
                },
            ],
        };
        let diff_json = serde_json::to_value(&diff).unwrap();
        assert_eq!(diff_json["snapshotId"], "1700000000000-pre_conflict");
        assert_eq!(diff_json["lines"][0]["kind"], "equal");
        assert_eq!(diff_json["lines"][1]["kind"], "insert");
        assert_eq!(diff_json["lines"][2]["kind"], "delete");

        let cache = tempdir().unwrap();
        let workspace = tempdir().unwrap();
        let store = SnapshotStore::new(cache.path(), workspace.path());
        assert!(matches!(
            store.create_snapshot("../bad.md", "hi", SnapshotReason::Periodic),
            Err(AppError::InvalidPath(_))
        ));
        assert!(matches!(
            store.read_snapshot_content("Note.md", "missing-id"),
            Err(AppError::NotFound(_))
        ));
    }
}
