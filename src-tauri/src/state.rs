use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use chrono::{DateTime, SecondsFormat, Utc};
use notify::RecommendedWatcher;
use notify_debouncer_mini::Debouncer;
use nyatat_core::db::IndexDb;
use nyatat_core::error::AppError;
use nyatat_core::fs_ops::{
    atomic_write_lf, is_ignored_path, normalize_lf_and_strip_bom, resolve_safe_path, sha256_hex,
};
use nyatat_core::models::{
    FileTreeNode, NoteDocument, SaveNoteResult, SnapshotEntry, SnapshotReason,
};
use nyatat_core::parser::parse_note_content;
use nyatat_core::snapshots::SnapshotStore;
use serde::{Deserialize, Serialize};

use crate::ai::AiConfigStored;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub last_workspace: Option<String>,
    pub minimize_to_tray: bool,
    pub language: Option<String>,
    pub ai: AiConfigStored,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            last_workspace: None,
            minimize_to_tray: true,
            language: None,
            ai: AiConfigStored::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FolderViewConfig {
    pub view: String,
    pub kanban_columns: Vec<String>,
}

impl Default for FolderViewConfig {
    fn default() -> Self {
        Self {
            view: "list".to_string(),
            kanban_columns: vec![
                "To Do".to_string(),
                "In Progress".to_string(),
                "Done".to_string(),
            ],
        }
    }
}

fn default_all_priority() -> String {
    "all".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedViewConfig {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub query: String,
    #[serde(default = "default_all_priority")]
    pub priority: String,
    #[serde(default)]
    pub tag: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspaceConfig {
    pub theme: String,
    pub pinned_paths: Vec<String>,
    pub last_opened_path: Option<String>,
    pub folder_views: HashMap<String, FolderViewConfig>,
    pub minimize_to_tray: bool,
    pub saved_views: Vec<SavedViewConfig>,
}

impl Default for WorkspaceConfig {
    fn default() -> Self {
        Self {
            theme: "light".to_string(),
            pinned_paths: Vec::new(),
            last_opened_path: None,
            folder_views: HashMap::new(),
            minimize_to_tray: true,
            saved_views: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfigResponse {
    pub last_workspace: Option<String>,
    pub minimize_to_tray: bool,
    pub language: Option<String>,
    pub workspace_config: Option<WorkspaceConfig>,
}

/// Minimum elapsed seconds between automatic periodic snapshots for a note.
pub const PERIODIC_SNAPSHOT_INTERVAL_SECS: i64 = 300;

/// Time-to-live for hash-aware self-write suppression entries in `WorkspaceState::self_writes`.
pub const SELF_WRITE_TTL: Duration = Duration::from_secs(2);

/// Tauri window label for the primary Nyatat application window.
pub const MAIN_WINDOW_LABEL: &str = "main";

/// Tauri window label for the least-privilege Quick Capture window.
pub const QUICK_CAPTURE_WINDOW_LABEL: &str = "quick-capture";

/// Enforces runtime per-window IPC access control by verifying the invoking window label.
pub fn ensure_allowed_window_label(label: &str, allowed: &[&str]) -> Result<(), AppError> {
    if allowed.contains(&label) {
        Ok(())
    } else {
        Err(AppError::IoError(format!(
            "Command not permitted from window '{label}'"
        )))
    }
}

/// Restricts an IPC command so only the `"main"` window may invoke it.
pub fn ensure_main_window(window: &tauri::WebviewWindow) -> Result<(), AppError> {
    ensure_allowed_window_label(window.label(), &[MAIN_WINDOW_LABEL])
}

/// Permits an IPC command from `"main"` or `"quick-capture"` (per Spec 3.2 #10 allowlist).
pub fn ensure_quick_capture_or_main_window(window: &tauri::WebviewWindow) -> Result<(), AppError> {
    ensure_allowed_window_label(window.label(), &[MAIN_WINDOW_LABEL, QUICK_CAPTURE_WINDOW_LABEL])
}

/// Recorded self-initiated filesystem mutation used by the watcher to classify `"self"` vs `"external"`.
#[derive(Debug, Clone)]
pub struct SelfWriteEntry {
    pub hash: Option<String>,
    pub expires_at: Instant,
}

/// Active workspace runtime state shared across IPC commands, protocol handler, and reminder ticker.
pub struct WorkspaceState {
    pub root: PathBuf,
    pub name: String,
    pub db: Arc<IndexDb>,
    pub snapshots: Arc<SnapshotStore>,
    pub config_path: PathBuf,
    pub is_indexing: Arc<AtomicBool>,
    pub self_writes: Arc<RwLock<HashMap<String, SelfWriteEntry>>>,
}

pub fn should_take_periodic_snapshot(latest_created_at: Option<&str>, now: DateTime<Utc>) -> bool {
    let Some(ts_str) = latest_created_at else {
        return true;
    };
    let Ok(parsed) = DateTime::parse_from_rfc3339(ts_str) else {
        return true;
    };
    now.signed_duration_since(parsed.with_timezone(&Utc))
        > chrono::Duration::seconds(PERIODIC_SNAPSHOT_INTERVAL_SECS)
}

impl WorkspaceState {
    pub fn new(root: PathBuf, db: Arc<IndexDb>, app_cache_root: &Path) -> Self {
        let snapshots = Arc::new(SnapshotStore::new(app_cache_root, &root));
        Self::with_snapshots(root, db, snapshots)
    }

    pub fn with_snapshots(
        root: PathBuf,
        db: Arc<IndexDb>,
        snapshots: Arc<SnapshotStore>,
    ) -> Self {
        let name = root
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("Nyatat")
            .to_string();
        let config_path = root.join(".nyatat").join("workspace.json");
        Self {
            root,
            name,
            db,
            snapshots,
            config_path,
            is_indexing: Arc::new(AtomicBool::new(false)),
            self_writes: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub fn record_self_write(&self, rel_path: &str, hash: Option<&str>) {
        let now = Instant::now();
        let key = normalize_self_write_key(rel_path);
        if let Ok(mut guard) = self.self_writes.write() {
            guard.retain(|_, entry| entry.expires_at > now);
            guard.insert(
                key,
                SelfWriteEntry {
                    hash: hash.map(str::to_string),
                    expires_at: now + SELF_WRITE_TTL,
                },
            );
        }
    }

    pub fn clear_self_write_if_matches(&self, rel_path: &str, hash: Option<&str>) {
        let key = normalize_self_write_key(rel_path);
        if let Ok(mut guard) = self.self_writes.write() {
            if let Some(entry) = guard.get(&key) {
                if entry.hash.as_deref() == hash {
                    guard.remove(&key);
                }
            }
        }
    }

    pub fn classify_file_change(&self, rel_path: &str, disk_hash: &str) -> &'static str {
        let now = Instant::now();
        let key = normalize_self_write_key(rel_path);
        if let Ok(guard) = self.self_writes.read() {
            if let Some(entry) = guard.get(&key) {
                if entry.expires_at > now && entry.hash.as_deref() == Some(disk_hash) {
                    return "self";
                }
            }
        }
        "external"
    }

    pub fn is_self_delete(&self, rel_path: &str) -> bool {
        let now = Instant::now();
        let key = normalize_self_write_key(rel_path);
        if let Ok(guard) = self.self_writes.read() {
            if let Some(entry) = guard.get(&key) {
                return entry.expires_at > now && entry.hash.is_none();
            }
        }
        false
    }

    /// Captures a snapshot when `rel_path` is not ignored and either `reason` is explicitly
    /// provided or the newest snapshot is missing / older than `PERIODIC_SNAPSHOT_INTERVAL_SECS`.
    pub fn create_snapshot_if_needed(
        &self,
        rel_path: &str,
        current_content: &str,
        reason: Option<SnapshotReason>,
    ) -> Result<Option<SnapshotEntry>, AppError> {
        if is_ignored_path(&self.root, rel_path)? {
            return Ok(None);
        }

        match reason {
            Some(explicit_reason) => {
                let entry =
                    self.snapshots
                        .create_snapshot(rel_path, current_content, explicit_reason)?;
                Ok(Some(entry))
            }
            None => {
                let existing = self.snapshots.list_snapshots(rel_path)?;
                let latest_ts = existing.first().map(|entry| entry.created_at.as_str());
                if should_take_periodic_snapshot(latest_ts, Utc::now()) {
                    let entry = self.snapshots.create_snapshot(
                        rel_path,
                        current_content,
                        SnapshotReason::Periodic,
                    )?;
                    Ok(Some(entry))
                } else {
                    Ok(None)
                }
            }
        }
    }
}

/// Application-wide managed state in Tauri.
pub struct AppState {
    pub workspace: Arc<RwLock<Option<Arc<WorkspaceState>>>>,
    pub app_cache_root: PathBuf,
    pub app_config_root: PathBuf,
    pub minimize_to_tray: Arc<AtomicBool>,
    pub indexing_generation: Arc<AtomicU64>,
    pub config_lock: Arc<Mutex<()>>,
    pub watcher_handle: Mutex<Option<Debouncer<RecommendedWatcher>>>,
}

impl AppState {
    pub fn new(app_cache_root: PathBuf, app_config_root: PathBuf) -> Self {
        let initial_cfg = read_app_config_file(&app_config_root.join("app.json"));
        Self {
            workspace: Arc::new(RwLock::new(None)),
            app_cache_root,
            app_config_root,
            minimize_to_tray: Arc::new(AtomicBool::new(initial_cfg.minimize_to_tray)),
            indexing_generation: Arc::new(AtomicU64::new(0)),
            config_lock: Arc::new(Mutex::new(())),
            watcher_handle: Mutex::new(None),
        }
    }

    pub fn active_workspace(&self) -> Result<Arc<WorkspaceState>, AppError> {
        let guard = self
            .workspace
            .read()
            .map_err(|_| AppError::IoError("Workspace state lock poisoned".to_string()))?;
        guard
            .as_ref()
            .cloned()
            .ok_or_else(|| AppError::WorkspaceNotOpen("No workspace is currently open".to_string()))
    }

    pub fn active_workspace_opt(&self) -> Option<Arc<WorkspaceState>> {
        self.workspace.read().ok().and_then(|g| g.as_ref().cloned())
    }

    pub fn app_config_path(&self) -> PathBuf {
        self.app_config_root.join("app.json")
    }

    pub fn load_app_config(&self) -> AppConfig {
        let _guard = self.config_lock.lock().ok();
        read_app_config_file(&self.app_config_path())
    }

    pub fn save_app_config(&self, cfg: &AppConfig) -> Result<(), AppError> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|_| AppError::IoError("App config lock poisoned".to_string()))?;
        save_app_config_file(&self.app_config_path(), cfg)
    }

    pub fn update_app_config<F>(&self, f: F) -> Result<AppConfig, AppError>
    where
        F: FnOnce(&mut AppConfig) -> Result<(), AppError>,
    {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|_| AppError::IoError("App config lock poisoned".to_string()))?;
        let path = self.app_config_path();
        let mut cfg = read_app_config_file(&path);
        f(&mut cfg)?;
        save_app_config_file(&path, &cfg)?;
        Ok(cfg)
    }
}

pub fn save_app_config_file(path: &Path, cfg: &AppConfig) -> Result<(), AppError> {
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| AppError::ParseError(format!("Failed to serialize app.json: {e}")))?;
    atomic_write_lf(path, &format!("{json}\n"))?;
    Ok(())
}

/// Executes blocking workspace/SQLite I/O off the Tokio async worker pool.
pub async fn run_blocking<F, T>(f: F) -> Result<T, AppError>
where
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| AppError::IoError(format!("Background task panicked: {e}")))?
}

/// Canonicalizes a workspace root directory and normalizes Windows verbatim prefixes (`\\?\`).
pub fn canonical_workspace_root(path: &Path) -> Result<PathBuf, AppError> {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(AppError::NotFound(format!(
                "Workspace directory not found: {}",
                path.display()
            )));
        }
        Err(e) => return Err(AppError::IoError(e.to_string())),
    };
    if !meta.is_dir() {
        return Err(AppError::InvalidPath(format!(
            "Workspace path is not a directory: {}",
            path.display()
        )));
    }

    let canon = std::fs::canonicalize(path)?;
    #[cfg(windows)]
    {
        let s = canon.to_string_lossy();
        if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
            return Ok(PathBuf::from(format!(r"\\{stripped}")));
        }
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return Ok(PathBuf::from(stripped));
        }
    }
    Ok(canon)
}

pub fn read_app_config_file(path: &Path) -> AppConfig {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<AppConfig>(s.trim_start_matches('\u{feff}')).ok())
        .unwrap_or_default()
}

pub fn workspace_config_exists(ws: &WorkspaceState) -> bool {
    resolve_safe_path(&ws.root, ".nyatat/workspace.json", true).is_ok()
}

pub fn load_workspace_config(ws: &WorkspaceState) -> WorkspaceConfig {
    if !workspace_config_exists(ws) {
        return WorkspaceConfig::default();
    }
    std::fs::read_to_string(&ws.config_path)
        .ok()
        .and_then(|s| serde_json::from_str::<WorkspaceConfig>(s.trim_start_matches('\u{feff}')).ok())
        .unwrap_or_default()
}

pub fn save_workspace_config_file(
    ws: &WorkspaceState,
    cfg: &WorkspaceConfig,
) -> Result<(), AppError> {
    let target = resolve_safe_path(&ws.root, ".nyatat/workspace.json", false)?;
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| AppError::ParseError(format!("Failed to serialize workspace.json: {e}")))?;
    atomic_write_lf(&target, &format!("{json}\n"))?;
    Ok(())
}

pub fn workspace_db_path(app_cache_root: &Path, canon_root: &Path) -> PathBuf {
    let hash = sha256_hex(&canon_root.to_string_lossy());
    let hash16 = &hash[..16];
    app_cache_root
        .join("workspaces")
        .join(hash16)
        .join("index.db")
}

pub fn file_meta_ms_size(abs_path: &Path) -> Result<(i64, i64), AppError> {
    let meta = std::fs::metadata(abs_path)?;
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0);
    let file_size = i64::try_from(meta.len()).unwrap_or(i64::MAX);
    Ok((mtime_ms, file_size))
}

pub fn system_time_to_rfc3339(time: SystemTime) -> String {
    let dt: DateTime<Utc> = time.into();
    dt.to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub fn now_utc_rfc3339() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

pub fn flatten_tree_files(nodes: &[FileTreeNode], out: &mut Vec<String>) {
    for node in nodes {
        if node.is_dir {
            if let Some(children) = &node.children {
                flatten_tree_files(children, out);
            }
        } else {
            out.push(node.rel_path.clone());
        }
    }
}

/// Blocks note IPC commands from touching reserved directories (`.git`, `.nyatat`, `assets`, dotfiles).
pub fn ensure_note_rel_path(rel_path: &str) -> Result<(), AppError> {
    if rel_path.is_empty()
        || rel_path.starts_with('/')
        || rel_path.contains('\\')
        || rel_path.contains('\0')
    {
        return Err(AppError::InvalidPath(format!(
            "Invalid relative path: {rel_path}"
        )));
    }
    for seg in rel_path.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(AppError::InvalidPath(format!(
                "Invalid path segment in: {rel_path}"
            )));
        }
        if seg.starts_with('.') || seg.eq_ignore_ascii_case("assets") {
            return Err(AppError::IgnoredPath(format!(
                "Reserved path not accessible as a note: {rel_path}"
            )));
        }
    }
    Ok(())
}

/// Indexes already-written LF content into SQLite and returns `(page_id, updated_at)`.
pub fn index_note_content(
    ws: &WorkspaceState,
    rel_path: &str,
    abs_path: &Path,
    normalized_content: &str,
    content_hash: &str,
    is_initial_scan: bool,
) -> Result<(String, String), AppError> {
    let (mtime_ms, file_size) = file_meta_ms_size(abs_path)?;
    let parsed = parse_note_content(rel_path, normalized_content);
    let page_id = ws.db.upsert_page(
        rel_path,
        mtime_ms,
        file_size,
        content_hash,
        &parsed,
        is_initial_scan,
    )?;
    let updated_at = extract_updated_at(&parsed.frontmatter, abs_path).unwrap_or_else(now_utc_rfc3339);
    Ok((page_id, updated_at))
}

pub fn normalize_self_write_key(rel_path: &str) -> String {
    rel_path.replace('\\', "/").trim_start_matches('/').to_string()
}

pub fn write_and_index_note(
    ws: &WorkspaceState,
    rel_path: &str,
    abs_path: &Path,
    content: &str,
    is_initial_scan: bool,
) -> Result<SaveNoteResult, AppError> {
    let normalized = normalize_lf_and_strip_bom(content.as_bytes())?;
    let pre_hash = sha256_hex(&normalized);
    ws.record_self_write(rel_path, Some(&pre_hash));

    let content_hash = match atomic_write_lf(abs_path, &normalized) {
        Ok(hash) => hash,
        Err(err) => {
            ws.clear_self_write_if_matches(rel_path, Some(&pre_hash));
            return Err(err);
        }
    };
    ws.record_self_write(rel_path, Some(&content_hash));

    let (id, updated_at) =
        index_note_content(ws, rel_path, abs_path, &normalized, &content_hash, is_initial_scan)?;
    Ok(SaveNoteResult {
        content_hash,
        updated_at,
        id,
    })
}

pub fn build_note_document(
    rel_path: &str,
    abs_path: &Path,
    normalized_raw: String,
) -> NoteDocument {
    let content_hash = sha256_hex(&normalized_raw);
    let parsed = parse_note_content(rel_path, &normalized_raw);
    let id = parsed
        .frontmatter
        .get("id")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| sha256_hex(rel_path));
    let updated_at = extract_updated_at(&parsed.frontmatter, abs_path);

    NoteDocument {
        id,
        rel_path: rel_path.to_string(),
        title: parsed.title,
        icon: parsed.icon,
        has_frontmatter: parsed.has_frontmatter,
        frontmatter: parsed.frontmatter,
        body_markdown: parsed.body_markdown,
        raw_content: normalized_raw,
        content_hash,
        updated_at,
    }
}

fn extract_updated_at(
    frontmatter: &serde_json::Map<String, serde_json::Value>,
    abs_path: &Path,
) -> Option<String> {
    for key in ["updated_at", "updatedAt", "updated"] {
        if let Some(s) = frontmatter
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(s.to_string());
        }
    }
    std::fs::metadata(abs_path)
        .ok()
        .and_then(|m| m.modified().ok())
        .map(system_time_to_rfc3339)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_read_app_config_strips_utf8_bom() {
        let dir = std::env::temp_dir().join(format!("nyatat-bom-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("app.json");
        std::fs::write(
            &path,
            "\u{feff}{\"lastWorkspace\":\"D:\\\\Notes\",\"minimizeToTray\":false}",
        )
        .unwrap();
        let cfg = read_app_config_file(&path);
        assert_eq!(cfg.last_workspace.as_deref(), Some("D:\\Notes"));
        assert!(!cfg.minimize_to_tray);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
