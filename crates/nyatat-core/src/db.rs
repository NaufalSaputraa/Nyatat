use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{DateTime, Duration, NaiveDateTime, Utc};
use rusqlite::{
    params, params_from_iter, types::Value as SqlValue, Connection, ErrorCode, OptionalExtension,
    TransactionBehavior,
};

use crate::error::AppError;
use crate::fs_ops::sha256_hex;
use crate::models::{BacklinkItem, Priority, SearchHit, SnippetToken, TaskItem, TaskKind};
use crate::parser::{extract_inline_task_display, strip_md_suffix_ci, ParsedNote};

const SCHEMA_VERSION: i64 = 1;
const REMINDER_GRACE_MINUTES: i64 = 15;

const PRAGMAS_SQL: &str = "
PRAGMA busy_timeout = 5000;
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
";

const SCHEMA_DDL: &str = "
CREATE TABLE IF NOT EXISTS workspace_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pages (
    id               TEXT PRIMARY KEY,
    rel_path         TEXT NOT NULL UNIQUE,
    folder_path      TEXT NOT NULL DEFAULT '',
    title            TEXT NOT NULL,
    icon             TEXT,
    has_frontmatter  INTEGER NOT NULL DEFAULT 0,
    frontmatter_json TEXT NOT NULL DEFAULT '{}',
    plain_text       TEXT NOT NULL DEFAULT '',
    word_count       INTEGER NOT NULL DEFAULT 0,
    content_hash     TEXT NOT NULL,
    is_pinned        INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT,
    updated_at       TEXT,
    reminder_at      TEXT,
    reminder_fired   INTEGER NOT NULL DEFAULT 0,
    file_mtime_ms    INTEGER NOT NULL,
    file_size        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pages_rel_path    ON pages(rel_path);
CREATE INDEX IF NOT EXISTS idx_pages_folder_path ON pages(folder_path);
CREATE INDEX IF NOT EXISTS idx_pages_pinned      ON pages(is_pinned) WHERE is_pinned = 1;
CREATE INDEX IF NOT EXISTS idx_pages_title       ON pages(lower(title));
CREATE INDEX IF NOT EXISTS idx_pages_reminder    ON pages(reminder_at) WHERE reminder_at IS NOT NULL AND reminder_fired = 0;

CREATE TABLE IF NOT EXISTS page_properties (
    page_id    TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE ON UPDATE CASCADE,
    prop_key   TEXT NOT NULL,
    prop_value TEXT NOT NULL,
    prop_type  TEXT NOT NULL DEFAULT 'string',
    PRIMARY KEY (page_id, prop_key, prop_value)
);

CREATE INDEX IF NOT EXISTS idx_props_key_val ON page_properties(prop_key, prop_value);

CREATE TABLE IF NOT EXISTS page_tasks (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    page_id        TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE ON UPDATE CASCADE,
    line_index     INTEGER NOT NULL,
    raw_text       TEXT NOT NULL,
    is_done        INTEGER NOT NULL DEFAULT 0,
    due_date       TEXT,
    reminder_at    TEXT,
    reminder_fired INTEGER NOT NULL DEFAULT 0,
    priority       TEXT
);

CREATE INDEX IF NOT EXISTS idx_tasks_page     ON page_tasks(page_id);
CREATE INDEX IF NOT EXISTS idx_tasks_done     ON page_tasks(is_done, due_date);
CREATE INDEX IF NOT EXISTS idx_tasks_reminder ON page_tasks(reminder_at) WHERE reminder_at IS NOT NULL AND reminder_fired = 0;

CREATE TABLE IF NOT EXISTS page_links (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    source_page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE ON UPDATE CASCADE,
    target_raw     TEXT NOT NULL,
    target_page_id TEXT REFERENCES pages(id) ON DELETE SET NULL ON UPDATE CASCADE,
    link_type      TEXT NOT NULL DEFAULT 'wikilink',
    heading_anchor TEXT,
    context_line   TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_links_source ON page_links(source_page_id);
CREATE INDEX IF NOT EXISTS idx_links_target ON page_links(target_page_id);
CREATE INDEX IF NOT EXISTS idx_links_raw    ON page_links(lower(target_raw));

CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
    page_id UNINDEXED,
    title,
    tags,
    plain_text,
    tokenize = 'unicode61 remove_diacritics 2'
);
";

enum OpenIssue {
    CorruptOrMismatch,
    Fatal(AppError),
}

/// SQLite WAL-backed search, task, and backlink index for a Nyatat workspace.
pub struct IndexDb {
    conn: Mutex<Connection>,
}

fn map_db_err(err: rusqlite::Error) -> AppError {
    AppError::DbError(err.to_string())
}

fn is_corruption_error(err: &rusqlite::Error) -> bool {
    matches!(
        err.sqlite_error_code(),
        Some(ErrorCode::DatabaseCorrupt | ErrorCode::NotADatabase)
    )
}

fn map_open_err(err: rusqlite::Error) -> OpenIssue {
    if is_corruption_error(&err) {
        OpenIssue::CorruptOrMismatch
    } else {
        OpenIssue::Fatal(AppError::DbError(err.to_string()))
    }
}

fn try_open_validated(db_path: &Path, pre_existing_non_empty: bool) -> Result<Connection, OpenIssue> {
    let conn = Connection::open(db_path).map_err(map_open_err)?;
    conn.execute_batch(PRAGMAS_SQL).map_err(map_open_err)?;

    let user_version: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(map_open_err)?;

    if pre_existing_non_empty {
        if user_version != SCHEMA_VERSION {
            return Err(OpenIssue::CorruptOrMismatch);
        }
        let mut stmt = conn
            .prepare("PRAGMA quick_check(1)")
            .map_err(map_open_err)?;
        let rows: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(map_open_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(map_open_err)?;
        if rows.len() != 1 || !rows[0].eq_ignore_ascii_case("ok") {
            return Err(OpenIssue::CorruptOrMismatch);
        }
    } else if user_version != 0 && user_version != SCHEMA_VERSION {
        return Err(OpenIssue::CorruptOrMismatch);
    }

    conn.execute_batch(SCHEMA_DDL).map_err(map_open_err)?;
    if user_version != SCHEMA_VERSION {
        conn.pragma_update(None, "user_version", SCHEMA_VERSION)
            .map_err(map_open_err)?;
    }

    Ok(conn)
}

fn sidecar_path(db_path: &Path, suffix: &str) -> PathBuf {
    let mut os = db_path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

fn quarantine_corrupt_db(db_path: &Path) -> Result<(), AppError> {
    for suffix in ["-wal", "-shm"] {
        let path = sidecar_path(db_path, suffix);
        if path.exists() {
            let _ = std::fs::remove_file(&path);
        }
    }

    if db_path.exists() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let file_name = db_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("index.db");
        let mut quarantine_path = db_path.with_file_name(format!("{file_name}.corrupt.{ts}"));
        let mut counter = 1u32;
        while quarantine_path.exists() {
            quarantine_path =
                db_path.with_file_name(format!("{file_name}.corrupt.{ts}.{counter}"));
            counter += 1;
        }
        std::fs::rename(db_path, &quarantine_path)?;
    }

    Ok(())
}

fn open_fresh_db(db_path: &Path) -> Result<Connection, AppError> {
    let conn = Connection::open(db_path).map_err(map_db_err)?;
    conn.execute_batch(PRAGMAS_SQL).map_err(map_db_err)?;
    conn.execute_batch(SCHEMA_DDL).map_err(map_db_err)?;
    conn.pragma_update(None, "user_version", SCHEMA_VERSION)
        .map_err(map_db_err)?;
    Ok(conn)
}

fn folder_from_rel_path(rel_path: &str) -> String {
    rel_path
        .rsplit_once('/')
        .map(|(dir, _)| dir.to_string())
        .unwrap_or_default()
}

fn rel_path_candidates(rel_path: &str, title: &str) -> [String; 5] {
    let rel_lower = rel_path.to_lowercase();
    let rel_no_ext = strip_md_suffix_ci(&rel_lower).to_string();
    let file_name = rel_lower
        .rsplit_once('/')
        .map(|(_, name)| name.to_string())
        .unwrap_or_else(|| rel_lower.clone());
    let stem = strip_md_suffix_ci(&file_name).to_string();
    let title_lower = title.trim().to_lowercase();
    [rel_lower, rel_no_ext, file_name, stem, title_lower]
}

fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn resolve_target_page(conn: &Connection, target_raw: &str) -> Result<Option<(String, String)>, AppError> {
    let trimmed = target_raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }

    let target_no_ext = strip_md_suffix_ci(trimmed);
    let target_with_md = format!("{target_no_ext}.md");

    if let Some(hit) = conn
        .query_row(
            "SELECT id, rel_path FROM pages
             WHERE lower(rel_path) = lower(?1) OR lower(rel_path) = lower(?2)
             LIMIT 1",
            params![&target_with_md, trimmed],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(map_db_err)?
    {
        return Ok(Some(hit));
    }

    if let Some(hit) = conn
        .query_row(
            "SELECT id, rel_path FROM pages
             WHERE lower(title) = lower(?1) OR lower(title) = lower(?2)
             ORDER BY length(rel_path) ASC, rel_path ASC
             LIMIT 1",
            params![trimmed, target_no_ext],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(map_db_err)?
    {
        return Ok(Some(hit));
    }

    if !target_no_ext.contains('/') {
        let like_pattern = format!("%/{}", escape_like(&target_with_md.to_lowercase()));
        if let Some(hit) = conn
            .query_row(
                "SELECT id, rel_path FROM pages
                 WHERE lower(rel_path) LIKE ?1 ESCAPE '\\'
                 ORDER BY length(rel_path) ASC, rel_path ASC
                 LIMIT 1",
                [&like_pattern],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(map_db_err)?
        {
            return Ok(Some(hit));
        }
    }

    Ok(None)
}

fn json_value_to_string(val: &serde_json::Value) -> Option<String> {
    match val {
        serde_json::Value::Null => None,
        serde_json::Value::String(s) => {
            let t = s.trim();
            (!t.is_empty()).then(|| t.to_string())
        }
        serde_json::Value::Number(n) => Some(n.to_string()),
        serde_json::Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn extract_frontmatter_string(
    fm: &serde_json::Map<String, serde_json::Value>,
    keys: &[&str],
) -> Option<String> {
    for key in keys {
        if let Some(s) = fm.get(*key).and_then(json_value_to_string) {
            return Some(s);
        }
    }
    None
}

fn extract_frontmatter_tags(fm: &serde_json::Map<String, serde_json::Value>) -> Vec<String> {
    let mut tags = Vec::new();
    let mut seen = HashSet::new();

    for key in ["tags", "tag"] {
        let Some(val) = fm.get(key) else {
            continue;
        };
        match val {
            serde_json::Value::Array(arr) => {
                for item in arr {
                    if let Some(raw) = json_value_to_string(item) {
                        let clean = raw.trim_start_matches('#').trim();
                        if !clean.is_empty() && seen.insert(clean.to_ascii_lowercase()) {
                            tags.push(clean.to_string());
                        }
                    }
                }
            }
            other => {
                if let Some(raw) = json_value_to_string(other) {
                    let clean = raw.trim_start_matches('#').trim();
                    if !clean.is_empty() && seen.insert(clean.to_ascii_lowercase()) {
                        tags.push(clean.to_string());
                    }
                }
            }
        }
    }

    tags
}

fn is_status_done(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_lowercase().as_str(),
        "done" | "completed" | "selesai"
    )
}

fn parse_priority_str(s: Option<&str>) -> Option<Priority> {
    match s?.trim().to_ascii_lowercase().as_str() {
        "high" => Some(Priority::High),
        "medium" => Some(Priority::Medium),
        "low" => Some(Priority::Low),
        _ => None,
    }
}

fn priority_to_db_str(p: Priority) -> &'static str {
    match p {
        Priority::High => "high",
        Priority::Medium => "medium",
        Priority::Low => "low",
    }
}

fn parse_utc_timestamp(raw: &str) -> Option<DateTime<Utc>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.with_timezone(&Utc));
    }
    for fmt in [
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
    ] {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(trimmed, fmt) {
            return Some(DateTime::<Utc>::from_naive_utc_and_offset(ndt, Utc));
        }
    }
    None
}

fn is_past_grace_window(reminder_at: Option<&str>, now_utc: DateTime<Utc>) -> bool {
    let Some(raw) = reminder_at else {
        return false;
    };
    let Some(rem_dt) = parse_utc_timestamp(raw) else {
        return false;
    };
    rem_dt < (now_utc - Duration::minutes(REMINDER_GRACE_MINUTES))
}

fn strip_control_delimiters(s: &str) -> String {
    s.chars()
        .map(|c| if c == '\u{0001}' || c == '\u{0002}' { ' ' } else { c })
        .collect()
}

fn build_fts5_query(query: &str) -> Option<String> {
    let mut terms = Vec::new();
    let mut current = String::new();

    for ch in query.chars() {
        if ch.is_alphanumeric() {
            current.push(ch);
        } else if !current.is_empty() {
            terms.push(format!("\"{}\"*", current.replace('"', "\"\"")));
            current.clear();
        }
    }
    if !current.is_empty() {
        terms.push(format!("\"{}\"*", current.replace('"', "\"\"")));
    }

    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" "))
    }
}

fn split_snippet_tokens(raw: &str) -> Vec<SnippetToken> {
    let mut tokens = Vec::new();
    let mut buf = String::new();
    let mut in_highlight = false;

    for ch in raw.chars() {
        match ch {
            '\u{0001}' => {
                if !in_highlight {
                    if !buf.is_empty() {
                        tokens.push(SnippetToken {
                            text: std::mem::take(&mut buf),
                            highlight: false,
                        });
                    }
                    in_highlight = true;
                }
            }
            '\u{0002}' => {
                if in_highlight {
                    if !buf.is_empty() {
                        tokens.push(SnippetToken {
                            text: std::mem::take(&mut buf),
                            highlight: true,
                        });
                    }
                    in_highlight = false;
                }
            }
            _ => buf.push(ch),
        }
    }

    if !buf.is_empty() {
        tokens.push(SnippetToken {
            text: buf,
            highlight: in_highlight,
        });
    }

    tokens
}

fn parse_frontmatter_map(json_str: &str) -> serde_json::Map<String, serde_json::Value> {
    serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(json_str).unwrap_or_default()
}

fn page_task_from_row(
    page_id: String,
    rel_path: String,
    title: String,
    frontmatter_json: &str,
    reminder_at: Option<String>,
    content_hash: String,
) -> (TaskItem, bool) {
    let fm = parse_frontmatter_map(frontmatter_json);
    let status_opt = extract_frontmatter_string(&fm, &["status"]);
    let has_status = status_opt.is_some();
    let status = status_opt.unwrap_or_default();
    let is_done = !status.is_empty() && is_status_done(&status);
    let priority = parse_priority_str(extract_frontmatter_string(&fm, &["priority"]).as_deref());
    let due_date = extract_frontmatter_string(&fm, &["due_date", "dueDate", "due"]);
    let recurrence = extract_frontmatter_string(&fm, &["recurrence"]);
    let tags = extract_frontmatter_tags(&fm);

    let item = TaskItem {
        kind: TaskKind::Page,
        page_id,
        rel_path,
        page_title: title.clone(),
        line_index: None,
        title,
        status,
        is_done,
        priority,
        due_date,
        reminder_at,
        recurrence,
        tags,
        content_hash,
    };
    (item, has_status)
}

fn append_property_filters(
    sql: &mut String,
    params: &mut Vec<SqlValue>,
    tag: Option<&str>,
    status: Option<&str>,
) {
    if let Some(tag_val) = tag.map(|s| s.trim().trim_start_matches('#').trim()).filter(|s| !s.is_empty()) {
        params.push(SqlValue::Text(tag_val.to_string()));
        let idx = params.len();
        sql.push_str(&format!(
            " AND EXISTS (
                SELECT 1 FROM page_properties pp
                WHERE pp.page_id = p.id
                  AND lower(pp.prop_key) IN ('tags', 'tag')
                  AND lower(pp.prop_value) = lower(?{idx})
            )"
        ));
    }

    if let Some(status_val) = status.map(str::trim).filter(|s| !s.is_empty()) {
        params.push(SqlValue::Text(status_val.to_string()));
        let idx = params.len();
        sql.push_str(&format!(
            " AND EXISTS (
                SELECT 1 FROM page_properties pp
                WHERE pp.page_id = p.id
                  AND lower(pp.prop_key) = 'status'
                  AND lower(pp.prop_value) = lower(?{idx})
            )"
        ));
    }
}

impl IndexDb {
    fn lock_conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>, AppError> {
        self.conn
            .lock()
            .map_err(|_| AppError::DbError("Index database lock poisoned".to_string()))
    }

    /// Opens an existing index database or recovers from corruption/version mismatch by
    /// quarantining the broken file to `*.corrupt.<unix_ms>` and creating a fresh index.
    pub fn open_or_recover(db_path: &Path) -> Result<(Self, bool), AppError> {
        if let Some(parent) = db_path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }

        let pre_existing_non_empty = std::fs::metadata(db_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

        match try_open_validated(db_path, pre_existing_non_empty) {
            Ok(conn) => Ok((
                Self {
                    conn: Mutex::new(conn),
                },
                false,
            )),
            Err(OpenIssue::CorruptOrMismatch) => {
                quarantine_corrupt_db(db_path)?;
                let fresh = open_fresh_db(db_path)?;
                Ok((
                    Self {
                        conn: Mutex::new(fresh),
                    },
                    true,
                ))
            }
            Err(OpenIssue::Fatal(err)) => Err(err),
        }
    }

    /// Inserts or updates a parsed note using true `ON CONFLICT(id) DO UPDATE` and
    /// cascades ID transitions so backlinks survive repeated saves.
    pub fn upsert_page(
        &self,
        rel_path: &str,
        file_mtime_ms: i64,
        file_size: i64,
        content_hash: &str,
        parsed: &ParsedNote,
        is_initial_scan: bool,
    ) -> Result<String, AppError> {
        let mut conn = self.lock_conn()?;
        // Acquire WAL write lock upfront so busy_timeout waits cleanly instead of failing
        // immediately on a read-to-write snapshot upgrade (SQLITE_BUSY).
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_db_err)?;

        let candidate_id = extract_frontmatter_string(&parsed.frontmatter, &["id"])
            .unwrap_or_else(|| sha256_hex(rel_path));
        let collision_other: Option<String> = tx
            .query_row(
                "SELECT rel_path FROM pages WHERE id = ?1 AND rel_path != ?2",
                params![&candidate_id, rel_path],
                |r| r.get(0),
            )
            .optional()
            .map_err(map_db_err)?;
        let page_id = if collision_other.is_some() {
            sha256_hex(rel_path)
        } else {
            candidate_id
        };

        let existing_id: Option<String> = tx
            .query_row(
                "SELECT id FROM pages WHERE rel_path = ?1",
                [rel_path],
                |r| r.get(0),
            )
            .optional()
            .map_err(map_db_err)?;

        if let Some(ref old_id) = existing_id {
            if old_id != &page_id {
                tx.execute(
                    "UPDATE pages SET id = ?1 WHERE id = ?2",
                    params![&page_id, old_id],
                )
                .map_err(map_db_err)?;
                tx.execute("DELETE FROM pages_fts WHERE page_id = ?1", [old_id])
                    .map_err(map_db_err)?;
            }
        }

        let folder_path = folder_from_rel_path(rel_path);
        let has_frontmatter = if parsed.has_frontmatter { 1i64 } else { 0i64 };
        let frontmatter_json =
            serde_json::to_string(&parsed.frontmatter).unwrap_or_else(|_| "{}".to_string());
        let word_count = parsed.plain_text.split_whitespace().count() as i64;
        let is_pinned = if parsed.is_pinned { 1i64 } else { 0i64 };
        let created_at = extract_frontmatter_string(&parsed.frontmatter, &["created_at", "createdAt", "created"]);
        let updated_at = extract_frontmatter_string(&parsed.frontmatter, &["updated_at", "updatedAt", "updated"]);
        let reminder_at = extract_frontmatter_string(&parsed.frontmatter, &["reminder_at", "reminderAt"]);
        let page_is_done = extract_frontmatter_string(&parsed.frontmatter, &["status"])
            .as_deref()
            .is_some_and(is_status_done);

        let now_utc = Utc::now();
        let force_page_fired = if page_is_done
            || (is_initial_scan && is_past_grace_window(reminder_at.as_deref(), now_utc))
        {
            1i64
        } else {
            0i64
        };

        tx.execute(
            "INSERT INTO pages (
                id, rel_path, folder_path, title, icon, has_frontmatter, frontmatter_json,
                plain_text, word_count, content_hash, is_pinned, created_at, updated_at,
                reminder_at, reminder_fired, file_mtime_ms, file_size
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
            ON CONFLICT(id) DO UPDATE SET
                rel_path = excluded.rel_path,
                folder_path = excluded.folder_path,
                title = excluded.title,
                icon = excluded.icon,
                has_frontmatter = excluded.has_frontmatter,
                frontmatter_json = excluded.frontmatter_json,
                plain_text = excluded.plain_text,
                word_count = excluded.word_count,
                content_hash = excluded.content_hash,
                is_pinned = excluded.is_pinned,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at,
                reminder_at = excluded.reminder_at,
                reminder_fired = CASE
                    WHEN ?15 = 1 THEN 1
                    WHEN pages.reminder_at IS excluded.reminder_at THEN pages.reminder_fired
                    ELSE excluded.reminder_fired
                END,
                file_mtime_ms = excluded.file_mtime_ms,
                file_size = excluded.file_size",
            params![
                &page_id,
                rel_path,
                &folder_path,
                &parsed.title,
                &parsed.icon,
                has_frontmatter,
                &frontmatter_json,
                &parsed.plain_text,
                word_count,
                content_hash,
                is_pinned,
                &created_at,
                &updated_at,
                &reminder_at,
                force_page_fired,
                file_mtime_ms,
                file_size,
            ],
        )
        .map_err(map_db_err)?;

        // Replace frontmatter properties
        tx.execute("DELETE FROM page_properties WHERE page_id = ?1", [&page_id])
            .map_err(map_db_err)?;
        {
            let mut prop_stmt = tx
                .prepare_cached(
                    "INSERT OR IGNORE INTO page_properties (page_id, prop_key, prop_value, prop_type)
                     VALUES (?1, ?2, ?3, ?4)",
                )
                .map_err(map_db_err)?;
            for prop in &parsed.properties {
                prop_stmt
                    .execute(params![&page_id, &prop.key, &prop.value, &prop.prop_type])
                    .map_err(map_db_err)?;
            }
        }

        // Preserve already-fired status on unchanged inline task reminders during re-upserts
        let mut previously_fired_tasks: HashSet<(String, String)> = HashSet::new();
        {
            let mut fired_stmt = tx
                .prepare_cached(
                    "SELECT raw_text, reminder_at FROM page_tasks
                     WHERE page_id = ?1 AND reminder_fired = 1 AND reminder_at IS NOT NULL",
                )
                .map_err(map_db_err)?;
            let rows = fired_stmt
                .query_map([&page_id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(map_db_err)?;
            for row in rows {
                previously_fired_tasks.insert(row.map_err(map_db_err)?);
            }
        }

        tx.execute("DELETE FROM page_tasks WHERE page_id = ?1", [&page_id])
            .map_err(map_db_err)?;
        {
            let mut task_stmt = tx
                .prepare_cached(
                    "INSERT INTO page_tasks (
                        page_id, line_index, raw_text, is_done, due_date, reminder_at, reminder_fired, priority
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                )
                .map_err(map_db_err)?;
            for task in &parsed.tasks {
                let task_fired = if task.is_done
                    || (is_initial_scan && is_past_grace_window(task.reminder_at.as_deref(), now_utc))
                    || task
                        .reminder_at
                        .as_ref()
                        .is_some_and(|rem| previously_fired_tasks.contains(&(task.raw_text.clone(), rem.clone())))
                {
                    1i64
                } else {
                    0i64
                };
                task_stmt
                    .execute(params![
                        &page_id,
                        task.line_index as i64,
                        &task.raw_text,
                        if task.is_done { 1i64 } else { 0i64 },
                        &task.due_date,
                        &task.reminder_at,
                        task_fired,
                        task.priority.map(priority_to_db_str),
                    ])
                    .map_err(map_db_err)?;
            }
        }

        // Replace outgoing links and resolve targets
        tx.execute("DELETE FROM page_links WHERE source_page_id = ?1", [&page_id])
            .map_err(map_db_err)?;
        {
            let mut link_stmt = tx
                .prepare_cached(
                    "INSERT INTO page_links (
                        source_page_id, target_raw, target_page_id, link_type, heading_anchor, context_line
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )
                .map_err(map_db_err)?;
            for link in &parsed.links {
                let target_page_id =
                    resolve_target_page(&tx, &link.target_raw)?.map(|(id, _)| id);
                link_stmt
                    .execute(params![
                        &page_id,
                        &link.target_raw,
                        &target_page_id,
                        &link.link_type,
                        &link.heading_anchor,
                        &link.context_line,
                    ])
                    .map_err(map_db_err)?;
            }
        }

        // Resolve any previously dangling links pointing to this page
        let [c_rel, c_rel_no_ext, c_file_name, c_stem, c_title] =
            rel_path_candidates(rel_path, &parsed.title);
        tx.execute(
            "UPDATE page_links
             SET target_page_id = ?1
             WHERE target_page_id IS NULL
               AND (
                   lower(target_raw) = ?2
                   OR lower(target_raw) = ?3
                   OR lower(target_raw) = ?4
                   OR lower(target_raw) = ?5
                   OR lower(target_raw) = ?6
               )",
            params![&page_id, &c_rel, &c_rel_no_ext, &c_file_name, &c_stem, &c_title],
        )
        .map_err(map_db_err)?;

        // Refresh FTS5 row (strip control delimiters so content cannot spoof snippet markers)
        let mut all_tags = extract_frontmatter_tags(&parsed.frontmatter);
        let mut seen_tags: HashSet<String> =
            all_tags.iter().map(|t| t.to_ascii_lowercase()).collect();
        for task in &parsed.tasks {
            for tag in &task.tags {
                if seen_tags.insert(tag.to_ascii_lowercase()) {
                    all_tags.push(tag.clone());
                }
            }
        }
        let tags_joined = strip_control_delimiters(&all_tags.join(" "));
        let clean_title = strip_control_delimiters(&parsed.title);
        let clean_plain = strip_control_delimiters(&parsed.plain_text);

        tx.execute("DELETE FROM pages_fts WHERE page_id = ?1", [&page_id])
            .map_err(map_db_err)?;
        tx.execute(
            "INSERT INTO pages_fts (page_id, title, tags, plain_text) VALUES (?1, ?2, ?3, ?4)",
            params![&page_id, &clean_title, &tags_joined, &clean_plain],
        )
        .map_err(map_db_err)?;

        tx.commit().map_err(map_db_err)?;
        Ok(page_id)
    }

    /// Deletes a page and its FTS5 entry by relative path.
    pub fn delete_page_by_rel_path(&self, rel_path: &str) -> Result<(), AppError> {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_db_err)?;
        let existing_id: Option<String> = tx
            .query_row(
                "SELECT id FROM pages WHERE rel_path = ?1",
                [rel_path],
                |r| r.get(0),
            )
            .optional()
            .map_err(map_db_err)?;

        if let Some(page_id) = existing_id {
            tx.execute("DELETE FROM pages_fts WHERE page_id = ?1", [&page_id])
                .map_err(map_db_err)?;
            tx.execute("DELETE FROM pages WHERE id = ?1", [&page_id])
                .map_err(map_db_err)?;
        }

        tx.commit().map_err(map_db_err)?;
        Ok(())
    }

    /// Returns `(file_mtime_ms, file_size)` keyed by `rel_path` for incremental diff scanning.
    pub fn get_indexed_mtimes(&self) -> Result<HashMap<String, (i64, i64)>, AppError> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare("SELECT rel_path, file_mtime_ms, file_size FROM pages")
            .map_err(map_db_err)?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    (r.get::<_, i64>(1)?, r.get::<_, i64>(2)?),
                ))
            })
            .map_err(map_db_err)?;

        let mut map = HashMap::new();
        for row in rows {
            let (path, meta) = row.map_err(map_db_err)?;
            map.insert(path, meta);
        }
        Ok(map)
    }

    /// Lists direct child pages inside `folder_path` as `TaskItem` (`kind = "page"`).
    pub fn list_folder_items(&self, folder_path: &str) -> Result<Vec<TaskItem>, AppError> {
        let normalized_folder = folder_path.trim_matches('/');
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, rel_path, title, frontmatter_json, reminder_at, content_hash
                 FROM pages
                 WHERE folder_path = ?1
                 ORDER BY is_pinned DESC, lower(title) ASC, rel_path ASC",
            )
            .map_err(map_db_err)?;

        let rows = stmt
            .query_map([normalized_folder], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, String>(5)?,
                ))
            })
            .map_err(map_db_err)?;

        let mut items = Vec::new();
        for row in rows {
            let (page_id, rel_path, title, fm_json, reminder_at, content_hash) =
                row.map_err(map_db_err)?;
            let (item, _) =
                page_task_from_row(page_id, rel_path, title, &fm_json, reminder_at, content_hash);
            items.push(item);
        }
        Ok(items)
    }

    /// Lists all Page Tasks (pages with a frontmatter `status`) plus all inline checklist tasks.
    pub fn list_all_tasks(&self) -> Result<Vec<TaskItem>, AppError> {
        let conn = self.lock_conn()?;
        let mut items = Vec::new();

        {
            let mut page_stmt = conn
                .prepare(
                    "SELECT p.id, p.rel_path, p.title, p.frontmatter_json, p.reminder_at, p.content_hash
                     FROM pages p
                     WHERE lower(p.rel_path) NOT LIKE 'templates/%'
                       AND EXISTS (
                           SELECT 1 FROM page_properties pp
                           WHERE pp.page_id = p.id AND lower(pp.prop_key) = 'status'
                       )
                     ORDER BY lower(p.title) ASC, p.rel_path ASC",
                )
                .map_err(map_db_err)?;
            let rows = page_stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                })
                .map_err(map_db_err)?;

            for row in rows {
                let (page_id, rel_path, title, fm_json, reminder_at, content_hash) =
                    row.map_err(map_db_err)?;
                let (item, has_status) = page_task_from_row(
                    page_id,
                    rel_path,
                    title,
                    &fm_json,
                    reminder_at,
                    content_hash,
                );
                if has_status {
                    items.push(item);
                }
            }
        }

        {
            let mut inline_stmt = conn
                .prepare(
                    "SELECT t.page_id, p.rel_path, p.title, t.line_index, t.raw_text,
                            t.is_done, t.due_date, t.reminder_at, t.priority, p.content_hash
                     FROM page_tasks t
                     JOIN pages p ON p.id = t.page_id
                     WHERE lower(p.rel_path) NOT LIKE 'templates/%'
                     ORDER BY p.rel_path ASC, t.line_index ASC",
                )
                .map_err(map_db_err)?;
            let rows = inline_stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, Option<String>>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, Option<String>>(8)?,
                        r.get::<_, String>(9)?,
                    ))
                })
                .map_err(map_db_err)?;

            for row in rows {
                let (
                    page_id,
                    rel_path,
                    page_title,
                    line_index,
                    raw_text,
                    is_done_int,
                    due_date,
                    reminder_at,
                    priority_raw,
                    content_hash,
                ) = row.map_err(map_db_err)?;

                let (clean_title, tags) = extract_inline_task_display(&raw_text);
                let title = if clean_title.is_empty() {
                    raw_text.clone()
                } else {
                    clean_title
                };
                let is_done = is_done_int != 0;

                items.push(TaskItem {
                    kind: TaskKind::Inline,
                    page_id,
                    rel_path,
                    page_title,
                    line_index: usize::try_from(line_index).ok(),
                    title,
                    status: if is_done {
                        "Done".to_string()
                    } else {
                        "To Do".to_string()
                    },
                    is_done,
                    priority: parse_priority_str(priority_raw.as_deref()),
                    due_date,
                    reminder_at,
                    recurrence: None,
                    tags,
                    content_hash,
                });
            }
        }

        Ok(items)
    }

    /// Searches indexed notes using weighted FTS5 `bm25(pages_fts, 0.0, 10.0, 5.0, 1.0)`
    /// and XSS-safe `\u{0001}`/`\u{0002}` snippet tokens.
    pub fn search_notes(
        &self,
        query: &str,
        tag: Option<&str>,
        status: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SearchHit>, AppError> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
        let conn = self.lock_conn()?;

        if query.trim().is_empty() {
            let mut sql = String::from(
                "SELECT p.id, p.rel_path, p.title, p.plain_text
                 FROM pages p
                 WHERE 1=1",
            );
            let mut params: Vec<SqlValue> = Vec::new();
            append_property_filters(&mut sql, &mut params, tag, status);
            params.push(SqlValue::Integer(limit_i64));
            let limit_idx = params.len();
            sql.push_str(&format!(
                " ORDER BY p.is_pinned DESC, COALESCE(p.updated_at, '') DESC, lower(p.title) ASC, p.rel_path ASC
                  LIMIT ?{limit_idx}"
            ));

            let mut stmt = conn.prepare(&sql).map_err(map_db_err)?;
            let rows = stmt
                .query_map(params_from_iter(params), |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })
                .map_err(map_db_err)?;

            let mut hits = Vec::new();
            for row in rows {
                let (page_id, rel_path, title, plain_text) = row.map_err(map_db_err)?;
                let preview: String = plain_text.chars().take(160).collect();
                let snippet_tokens = if preview.trim().is_empty() {
                    Vec::new()
                } else {
                    vec![SnippetToken {
                        text: preview,
                        highlight: false,
                    }]
                };
                hits.push(SearchHit {
                    page_id,
                    rel_path,
                    title,
                    snippet_tokens,
                    score: 0.0,
                });
            }
            return Ok(hits);
        }

        let Some(fts_query) = build_fts5_query(query) else {
            return Ok(Vec::new());
        };

        let mut sql = String::from(
            "SELECT p.id, p.rel_path, p.title,
                    snippet(pages_fts, 3, char(1), char(2), '…', 20) AS snip,
                    bm25(pages_fts, 0.0, 10.0, 5.0, 1.0) AS rank
             FROM pages_fts
             JOIN pages p ON p.id = pages_fts.page_id
             WHERE pages_fts MATCH ?1",
        );
        let mut params: Vec<SqlValue> = vec![SqlValue::Text(fts_query)];
        append_property_filters(&mut sql, &mut params, tag, status);
        params.push(SqlValue::Integer(limit_i64));
        let limit_idx = params.len();
        sql.push_str(&format!(" ORDER BY rank ASC, lower(p.title) ASC LIMIT ?{limit_idx}"));

        let mut stmt = conn.prepare(&sql).map_err(map_db_err)?;
        let rows = stmt
            .query_map(params_from_iter(params), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, f64>(4)?,
                ))
            })
            .map_err(map_db_err)?;

        let mut hits = Vec::new();
        for row in rows {
            let (page_id, rel_path, title, raw_snippet, raw_bm25) = row.map_err(map_db_err)?;
            let score = if raw_bm25 == 0.0 { 0.0 } else { -raw_bm25 };
            hits.push(SearchHit {
                page_id,
                rel_path,
                title,
                snippet_tokens: split_snippet_tokens(&raw_snippet),
                score,
            });
        }
        Ok(hits)
    }

    /// Returns `(title, rel_path, reminder_at)` for due unfired reminders within the
    /// 15-minute grace window and marks them `reminder_fired = 1` atomically.
    pub fn pop_due_reminders(&self, now_utc: &str) -> Result<Vec<(String, String, String)>, AppError> {
        let now_dt = parse_utc_timestamp(now_utc).ok_or_else(|| {
            AppError::ParseError(format!("Invalid UTC timestamp for reminders: {now_utc}"))
        })?;
        let window_start = now_dt - Duration::minutes(REMINDER_GRACE_MINUTES);

        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(map_db_err)?;

        let mut due_page_ids = Vec::new();
        let mut due_task_ids = Vec::new();
        let mut results: Vec<(DateTime<Utc>, String, String, String)> = Vec::new();

        {
            let mut page_stmt = tx
                .prepare(
                    "SELECT id, title, rel_path, reminder_at, frontmatter_json
                     FROM pages
                     WHERE reminder_at IS NOT NULL AND reminder_fired = 0",
                )
                .map_err(map_db_err)?;
            let rows = page_stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                    ))
                })
                .map_err(map_db_err)?;

            for row in rows {
                let (id, title, rel_path, rem_raw, fm_json) = row.map_err(map_db_err)?;
                let fm = parse_frontmatter_map(&fm_json);
                let is_done = extract_frontmatter_string(&fm, &["status"])
                    .as_deref()
                    .is_some_and(is_status_done);
                if is_done {
                    continue;
                }
                if let Some(rem_dt) = parse_utc_timestamp(&rem_raw) {
                    if rem_dt <= now_dt && rem_dt >= window_start {
                        due_page_ids.push(id);
                        results.push((rem_dt, title, rel_path, rem_raw));
                    }
                }
            }
        }

        {
            let mut task_stmt = tx
                .prepare(
                    "SELECT t.id, t.raw_text, p.rel_path, t.reminder_at
                     FROM page_tasks t
                     JOIN pages p ON p.id = t.page_id
                     WHERE t.reminder_at IS NOT NULL AND t.reminder_fired = 0 AND t.is_done = 0",
                )
                .map_err(map_db_err)?;
            let rows = task_stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })
                .map_err(map_db_err)?;

            for row in rows {
                let (task_id, raw_text, rel_path, rem_raw) = row.map_err(map_db_err)?;
                if let Some(rem_dt) = parse_utc_timestamp(&rem_raw) {
                    if rem_dt <= now_dt && rem_dt >= window_start {
                        let (clean_title, _) = extract_inline_task_display(&raw_text);
                        let title = if clean_title.is_empty() {
                            raw_text
                        } else {
                            clean_title
                        };
                        due_task_ids.push(task_id);
                        results.push((rem_dt, title, rel_path, rem_raw));
                    }
                }
            }
        }

        for id in &due_page_ids {
            tx.execute("UPDATE pages SET reminder_fired = 1 WHERE id = ?1", [id])
                .map_err(map_db_err)?;
        }
        for id in &due_task_ids {
            tx.execute(
                "UPDATE page_tasks SET reminder_fired = 1 WHERE id = ?1",
                [id],
            )
            .map_err(map_db_err)?;
        }

        tx.commit().map_err(map_db_err)?;

        results.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.2.cmp(&b.2)).then_with(|| a.1.cmp(&b.1)));
        Ok(results
            .into_iter()
            .map(|(_, title, rel_path, rem_raw)| (title, rel_path, rem_raw))
            .collect())
    }

    /// Lists resolved backlinks pointing to `page_id`.
    pub fn get_backlinks(&self, page_id: &str) -> Result<Vec<BacklinkItem>, AppError> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT l.source_page_id, p.rel_path, p.title, l.context_line
                 FROM page_links l
                 JOIN pages p ON p.id = l.source_page_id
                 WHERE l.target_page_id = ?1
                 ORDER BY lower(p.title) ASC, p.rel_path ASC, l.id ASC",
            )
            .map_err(map_db_err)?;

        let rows = stmt
            .query_map([page_id], |r| {
                Ok(BacklinkItem {
                    source_page_id: r.get(0)?,
                    source_rel_path: r.get(1)?,
                    source_title: r.get(2)?,
                    context_line: r.get(3)?,
                })
            })
            .map_err(map_db_err)?;

        rows.collect::<Result<Vec<_>, _>>().map_err(map_db_err)
    }

    /// Resolves a raw `[[Wiki-link]]` target to the matching page's `rel_path`.
    pub fn resolve_wikilink(&self, target_raw: &str) -> Result<Option<String>, AppError> {
        let conn = self.lock_conn()?;
        Ok(resolve_target_page(&conn, target_raw)?.map(|(_, rel_path)| rel_path))
    }

    /// Returns all indexed workspace notes and resolved `[[Wiki-link]]` edges for Graph View.
    pub fn get_workspace_graph(&self) -> Result<crate::models::WorkspaceGraph, AppError> {
        let conn = self.lock_conn()?;

        let mut tags_by_page: HashMap<String, Vec<String>> = HashMap::new();
        {
            let mut tag_stmt = conn
                .prepare(
                    "SELECT page_id, prop_value
                     FROM page_properties
                     WHERE lower(prop_key) IN ('tags', 'tag')
                     ORDER BY lower(prop_value) ASC",
                )
                .map_err(map_db_err)?;
            let tag_rows = tag_stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(map_db_err)?;
            for row in tag_rows {
                let (page_id, tag) = row.map_err(map_db_err)?;
                let entry = tags_by_page.entry(page_id).or_default();
                if !entry.iter().any(|existing| existing.eq_ignore_ascii_case(&tag)) {
                    entry.push(tag);
                }
            }
        }

        let mut edges = Vec::new();
        let mut degree_map: HashMap<String, usize> = HashMap::new();
        {
            let mut edge_stmt = conn
                .prepare(
                    "SELECT DISTINCT source_page_id, target_page_id
                     FROM page_links
                     WHERE target_page_id IS NOT NULL
                       AND source_page_id != target_page_id",
                )
                .map_err(map_db_err)?;
            let edge_rows = edge_stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(map_db_err)?;
            for row in edge_rows {
                let (source, target) = row.map_err(map_db_err)?;
                *degree_map.entry(source.clone()).or_insert(0) += 1;
                *degree_map.entry(target.clone()).or_insert(0) += 1;
                edges.push(crate::models::GraphEdge {
                    source,
                    target,
                    kind: "wikilink".to_string(),
                });
            }
        }

        let mut nodes = Vec::new();
        {
            let mut node_stmt = conn
                .prepare(
                    "SELECT id, rel_path, title, folder_path, icon
                     FROM pages
                     WHERE lower(rel_path) NOT LIKE 'templates/%'
                     ORDER BY lower(title) ASC, rel_path ASC",
                )
                .map_err(map_db_err)?;
            let node_rows = node_stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Option<String>>(4)?,
                    ))
                })
                .map_err(map_db_err)?;
            for row in node_rows {
                let (id, rel_path, title, folder_path, icon) = row.map_err(map_db_err)?;
                let tags = tags_by_page.remove(&id).unwrap_or_default();
                let link_count = degree_map.get(&id).copied().unwrap_or(0);
                nodes.push(crate::models::GraphNode {
                    id,
                    rel_path,
                    title,
                    folder_path,
                    icon,
                    tags,
                    link_count,
                });
            }
        }

        Ok(crate::models::WorkspaceGraph { nodes, edges })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs_ops::sha256_hex;
    use crate::models::{Priority, SnippetToken, TaskKind};
    use crate::parser::parse_note_content;
    use chrono::{Duration, SecondsFormat, Utc};
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn test_backlink_survives_repeated_saves() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("index.db");
        let (db, recovered) = IndexDb::open_or_recover(&db_path).unwrap();
        assert!(!recovered);

        // Insert page A without frontmatter ID -> deterministic sha256(rel_path)
        let a_raw_1 = "# A\nInitial content\n";
        let a_parsed_1 = parse_note_content("A.md", a_raw_1);
        let a_id_1 = db
            .upsert_page(
                "A.md",
                1000,
                a_raw_1.len() as i64,
                &sha256_hex(a_raw_1),
                &a_parsed_1,
                false,
            )
            .unwrap();
        assert_eq!(a_id_1, sha256_hex("A.md"));

        // Insert page B linking [[A]]
        let b_raw = "Reference to [[A]] here.\n";
        let b_parsed = parse_note_content("B.md", b_raw);
        let b_id = db
            .upsert_page(
                "B.md",
                1001,
                b_raw.len() as i64,
                &sha256_hex(b_raw),
                &b_parsed,
                false,
            )
            .unwrap();

        // Also test dangling link C -> [[FutureNote]] resolved later
        let c_raw = "Wait for [[FutureNote]].\n";
        let c_parsed = parse_note_content("C.md", c_raw);
        db.upsert_page(
            "C.md",
            1002,
            c_raw.len() as i64,
            &sha256_hex(c_raw),
            &c_parsed,
            false,
        )
        .unwrap();

        // Re-upsert A 3 times -> target_page_id must remain a_id_1 (never NULL)
        for i in 1..=3 {
            let updated = format!("# A\nRevision {i}\n");
            let parsed = parse_note_content("A.md", &updated);
            let id = db
                .upsert_page(
                    "A.md",
                    1010 + i,
                    updated.len() as i64,
                    &sha256_hex(&updated),
                    &parsed,
                    false,
                )
                .unwrap();
            assert_eq!(id, a_id_1);

            let target_id: Option<String> = {
                let conn = db.conn.lock().unwrap();
                conn.query_row(
                    "SELECT target_page_id FROM page_links WHERE source_page_id = ?1",
                    [&b_id],
                    |r| r.get(0),
                )
                .unwrap()
            };
            assert_eq!(target_id.as_deref(), Some(a_id_1.as_str()));
        }

        // Transition A from deterministic ID to ULID -> ON UPDATE CASCADE preserves link
        let ulid = "01JDX999999999999999999999";
        let a_ulid_raw = format!("---\nid: {ulid}\n---\n# A\nWith ULID\n");
        let a_ulid_parsed = parse_note_content("A.md", &a_ulid_raw);
        let returned_id = db
            .upsert_page(
                "A.md",
                2000,
                a_ulid_raw.len() as i64,
                &sha256_hex(&a_ulid_raw),
                &a_ulid_parsed,
                false,
            )
            .unwrap();
        assert_eq!(returned_id, ulid);

        let cascaded_target_id: Option<String> = {
            let conn = db.conn.lock().unwrap();
            conn.query_row(
                "SELECT target_page_id FROM page_links WHERE source_page_id = ?1",
                [&b_id],
                |r| r.get(0),
            )
            .unwrap()
        };
        assert_eq!(cascaded_target_id.as_deref(), Some(ulid));

        let backlinks = db.get_backlinks(ulid).unwrap();
        assert_eq!(backlinks.len(), 1);
        assert_eq!(backlinks[0].source_rel_path, "B.md");

        // Upsert FutureNote and confirm C's dangling backlink gets resolved
        let f_raw = "# FutureNote\nArrived\n";
        let f_parsed = parse_note_content("Folder/FutureNote.md", f_raw);
        let f_id = db
            .upsert_page(
                "Folder/FutureNote.md",
                3000,
                f_raw.len() as i64,
                &sha256_hex(f_raw),
                &f_parsed,
                false,
            )
            .unwrap();
        let future_backlinks = db.get_backlinks(&f_id).unwrap();
        assert_eq!(future_backlinks.len(), 1);
        assert_eq!(future_backlinks[0].source_rel_path, "C.md");
        assert_eq!(
            db.resolve_wikilink("FutureNote").unwrap().as_deref(),
            Some("Folder/FutureNote.md")
        );
    }

    #[test]
    fn test_xss_safe_fts5_delimiters_and_weighted_ranking() {
        let dir = tempdir().unwrap();
        let (db, _) = IndexDb::open_or_recover(&dir.path().join("index.db")).unwrap();

        let body_note = "---\ntitle: Random Note\n---\nPayload <img src=x onerror=alert(1)> and roadmap details.\n";
        let parsed_body = parse_note_content("BodyMatch.md", body_note);
        db.upsert_page(
            "BodyMatch.md",
            1000,
            body_note.len() as i64,
            &sha256_hex(body_note),
            &parsed_body,
            false,
        )
        .unwrap();

        let title_note = "---\ntitle: Roadmap\n---\nHigh level overview of milestones.\n";
        let parsed_title = parse_note_content("TitleMatch.md", title_note);
        db.upsert_page(
            "TitleMatch.md",
            1001,
            title_note.len() as i64,
            &sha256_hex(title_note),
            &parsed_title,
            false,
        )
        .unwrap();

        // XSS snippet test: raw text preserved with highlight=true token, no HTML tags injected
        let xss_hits = db.search_notes("onerror", None, None, 10).unwrap();
        assert_eq!(xss_hits.len(), 1);
        assert_eq!(xss_hits[0].rel_path, "BodyMatch.md");
        assert!(xss_hits[0]
            .snippet_tokens
            .iter()
            .any(|t| t == &SnippetToken {
                text: "onerror".to_string(),
                highlight: true,
            }));
        let reconstructed: String = xss_hits[0]
            .snippet_tokens
            .iter()
            .map(|t| t.text.as_str())
            .collect();
        assert!(reconstructed.contains("<img src=x onerror=alert(1)>"));
        assert!(!reconstructed.contains("<mark>"));

        // Weighted ranking: title match (weight 10.0) must outrank body match (weight 1.0)
        let ranked = db.search_notes("roadmap", None, None, 10).unwrap();
        assert_eq!(ranked.len(), 2);
        assert_eq!(ranked[0].rel_path, "TitleMatch.md");
        assert_eq!(ranked[1].rel_path, "BodyMatch.md");
        assert!(ranked[0].score > ranked[1].score);

        // Dangerous FTS5 operator/column/underscore syntax must never error
        assert!(db
            .search_notes(
                r#"NOT OR ___ https://example.com (alert) "unclosed * ^onerror"#,
                None,
                None,
                10
            )
            .is_ok());
        assert!(db.search_notes("___", None, None, 10).unwrap().is_empty());
        let punct_safe = db
            .search_notes(r#"(alert) * ^onerror <img src=x>"#, None, None, 10)
            .unwrap();
        assert_eq!(punct_safe.len(), 1);
        assert_eq!(punct_safe[0].rel_path, "BodyMatch.md");
    }

    #[test]
    fn test_grace_window_prevents_old_reminder_spam_on_rebuild() {
        let dir = tempdir().unwrap();
        let (db, _) = IndexDb::open_or_recover(&dir.path().join("index.db")).unwrap();

        let now = Utc::now();
        let now_str = now.to_rfc3339_opts(SecondsFormat::Secs, true);
        let old_rem = (now - Duration::hours(2)).to_rfc3339_opts(SecondsFormat::Secs, true);
        let recent_rem = (now - Duration::minutes(2)).to_rfc3339_opts(SecondsFormat::Secs, true);

        let old_note = format!("---\ntitle: Old Reminder\nreminder_at: \"{old_rem}\"\n---\nMissed\n");
        let parsed_old = parse_note_content("Old.md", &old_note);
        db.upsert_page(
            "Old.md",
            1000,
            old_note.len() as i64,
            &sha256_hex(&old_note),
            &parsed_old,
            true,
        )
        .unwrap();

        // Must be pre-marked as fired on initial scan because it's older than 15 minutes
        let due_after_old = db.pop_due_reminders(&now_str).unwrap();
        assert!(due_after_old.is_empty());

        let recent_note = format!(
            "---\ntitle: Recent Reminder\nreminder_at: \"{recent_rem}\"\n---\n- [ ] Inline due @remind({recent_rem})\n"
        );
        let parsed_recent = parse_note_content("Recent.md", &recent_note);
        db.upsert_page(
            "Recent.md",
            1001,
            recent_note.len() as i64,
            &sha256_hex(&recent_note),
            &parsed_recent,
            true,
        )
        .unwrap();

        let due_first = db.pop_due_reminders(&now_str).unwrap();
        assert_eq!(due_first.len(), 2);
        assert!(due_first
            .iter()
            .any(|(t, p, r)| t == "Recent Reminder" && p == "Recent.md" && r == &recent_rem));
        assert!(due_first
            .iter()
            .any(|(t, p, r)| t == "Inline due" && p == "Recent.md" && r == &recent_rem));

        // Subsequent pop must be empty because both were marked fired atomically
        let due_second = db.pop_due_reminders(&now_str).unwrap();
        assert!(due_second.is_empty());

        // Re-upserting Recent.md with unchanged reminder_at must preserve reminder_fired = 1
        let recent_edited = format!(
            "---\ntitle: Recent Reminder\nreminder_at: \"{recent_rem}\"\n---\nEdited body\n- [ ] Inline due @remind({recent_rem})\n"
        );
        let parsed_edited = parse_note_content("Recent.md", &recent_edited);
        db.upsert_page(
            "Recent.md",
            1002,
            recent_edited.len() as i64,
            &sha256_hex(&recent_edited),
            &parsed_edited,
            false,
        )
        .unwrap();
        assert!(db.pop_due_reminders(&now_str).unwrap().is_empty());
    }

    #[test]
    fn test_corrupt_sqlite_auto_recovery() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("index.db");
        let wal_path = dir.path().join("index.db-wal");
        let shm_path = dir.path().join("index.db-shm");

        fs::write(&db_path, b"corrupt garbage bytes not sqlite").unwrap();
        fs::write(&wal_path, b"stale wal").unwrap();
        fs::write(&shm_path, b"stale shm").unwrap();

        let (db, was_recovered) = IndexDb::open_or_recover(&db_path).unwrap();
        assert!(was_recovered);
        assert!(!wal_path.exists() || fs::read(&wal_path).map(|b| b != b"stale wal").unwrap_or(true));
        assert!(!shm_path.exists() || fs::read(&shm_path).map(|b| b != b"stale shm").unwrap_or(true));

        let quarantined: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("index.db.corrupt.")
            })
            .collect();
        assert_eq!(quarantined.len(), 1);
        assert_eq!(
            fs::read(quarantined[0].path()).unwrap(),
            b"corrupt garbage bytes not sqlite"
        );

        // Fresh DB must be fully functional and re-open cleanly without recovery
        let note = "# Healthy\nBack online\n";
        let parsed = parse_note_content("Healthy.md", note);
        db.upsert_page("Healthy.md", 1, note.len() as i64, &sha256_hex(note), &parsed, false)
            .unwrap();
        drop(db);

        let (_reopened, was_recovered_again) = IndexDb::open_or_recover(&db_path).unwrap();
        assert!(!was_recovered_again);

        // Wrong user_version on existing non-empty DB must also recover
        let mismatched_path = dir.path().join("version_mismatch.db");
        {
            let raw_conn = Connection::open(&mismatched_path).unwrap();
            raw_conn.execute("CREATE TABLE legacy(x INT)", []).unwrap();
            raw_conn.pragma_update(None, "user_version", 99i64).unwrap();
        }
        let (_fixed, recovered_mismatch) = IndexDb::open_or_recover(&mismatched_path).unwrap();
        assert!(recovered_mismatch);
    }

    #[test]
    fn test_list_all_tasks_only_includes_pages_with_status_plus_inline() {
        let dir = tempdir().unwrap();
        let (db, _) = IndexDb::open_or_recover(&dir.path().join("index.db")).unwrap();

        // Plain note without frontmatter status -> excluded from list_all_tasks, present in list_folder_items
        let plain = "---\ntitle: Meeting Notes\ntags: [work]\n---\nRegular notes without tasks.\n";
        let parsed_plain = parse_note_content("Notes/Meeting.md", plain);
        db.upsert_page(
            "Notes/Meeting.md",
            1000,
            plain.len() as i64,
            &sha256_hex(plain),
            &parsed_plain,
            false,
        )
        .unwrap();

        let folder_items = db.list_folder_items("Notes").unwrap();
        assert_eq!(folder_items.len(), 1);
        assert_eq!(folder_items[0].kind, TaskKind::Page);
        assert_eq!(folder_items[0].rel_path, "Notes/Meeting.md");

        // Page Task with status: "Done"
        let page_task = "---\ntitle: Ship Phase 1\nstatus: Done\npriority: high\ndue_date: 2026-12-10\n---\nDetails\n";
        let parsed_pt = parse_note_content("Tasks/Ship.md", page_task);
        db.upsert_page(
            "Tasks/Ship.md",
            1001,
            page_task.len() as i64,
            &sha256_hex(page_task),
            &parsed_pt,
            false,
        )
        .unwrap();

        // Note without status containing 2 inline tasks
        let daily = "---\ntitle: 2026-12-02\n---\n- [ ] Buy milk !medium @due(2026-12-03) #errands\n- [x] Finished item\n";
        let parsed_daily = parse_note_content("Daily/2026-12-02.md", daily);
        db.upsert_page(
            "Daily/2026-12-02.md",
            1002,
            daily.len() as i64,
            &sha256_hex(daily),
            &parsed_daily,
            false,
        )
        .unwrap();

        let all_tasks = db.list_all_tasks().unwrap();
        assert_eq!(all_tasks.len(), 3);
        assert!(!all_tasks.iter().any(|t| t.rel_path == "Notes/Meeting.md"));

        let ship = all_tasks
            .iter()
            .find(|t| t.kind == TaskKind::Page && t.rel_path == "Tasks/Ship.md")
            .unwrap();
        assert!(ship.is_done);
        assert_eq!(ship.status, "Done");
        assert_eq!(ship.priority, Some(Priority::High));
        assert_eq!(ship.due_date.as_deref(), Some("2026-12-10"));

        let milk = all_tasks
            .iter()
            .find(|t| t.kind == TaskKind::Inline && t.title.contains("Buy milk"))
            .unwrap();
        assert!(!milk.is_done);
        assert_eq!(milk.line_index, Some(3));
        assert_eq!(milk.priority, Some(Priority::Medium));
        assert_eq!(milk.due_date.as_deref(), Some("2026-12-03"));
        assert_eq!(milk.tags, vec!["errands"]);

        let finished = all_tasks
            .iter()
            .find(|t| t.kind == TaskKind::Inline && t.title == "Finished item")
            .unwrap();
        assert!(finished.is_done);
        assert_eq!(finished.line_index, Some(4));

        // Page with `due:` alias and template tasks under Templates/
        let due_alias = "---\ntitle: Alias Due\nstatus: todo\ndue: 2026-12-01\n---\nBody\n";
        let parsed_alias = parse_note_content("Projects/AliasDue.md", due_alias);
        db.upsert_page(
            "Projects/AliasDue.md",
            1003,
            due_alias.len() as i64,
            &sha256_hex(due_alias),
            &parsed_alias,
            false,
        )
        .unwrap();

        let tpl = "---\ntitle: Meeting Template\nstatus: To Do\n---\n- [ ] Template checklist item\n";
        let parsed_tpl = parse_note_content("Templates/Meeting.md", tpl);
        db.upsert_page(
            "Templates/Meeting.md",
            1004,
            tpl.len() as i64,
            &sha256_hex(tpl),
            &parsed_tpl,
            false,
        )
        .unwrap();

        let refreshed_tasks = db.list_all_tasks().unwrap();
        let alias_task = refreshed_tasks
            .iter()
            .find(|t| t.rel_path == "Projects/AliasDue.md")
            .unwrap();
        assert_eq!(alias_task.due_date.as_deref(), Some("2026-12-01"));
        assert!(!refreshed_tasks.iter().any(|t| t.rel_path.starts_with("Templates/")));
    }

    #[test]
    fn test_delete_mtimes_and_search_filters() {
        let dir = tempdir().unwrap();
        let (db, _) = IndexDb::open_or_recover(&dir.path().join("index.db")).unwrap();

        let n1 = "---\ntitle: Sprint Plan\ntags: [work, planning]\nstatus: In Progress\n---\nExecution plan for Q4.\n";
        let p1 = parse_note_content("Work/Sprint.md", n1);
        db.upsert_page("Work/Sprint.md", 555, n1.len() as i64, &sha256_hex(n1), &p1, false)
            .unwrap();

        let n2 = "---\ntitle: Grocery\ntags: [personal]\nstatus: Selesai\n---\nBuy coffee beans.\n";
        let p2 = parse_note_content("Personal/Grocery.md", n2);
        db.upsert_page("Personal/Grocery.md", 777, n2.len() as i64, &sha256_hex(n2), &p2, false)
            .unwrap();

        let mtimes = db.get_indexed_mtimes().unwrap();
        assert_eq!(mtimes.get("Work/Sprint.md"), Some(&(555, n1.len() as i64)));
        assert_eq!(mtimes.get("Personal/Grocery.md"), Some(&(777, n2.len() as i64)));

        // Filter without query string by tag and status
        let work_hits = db.search_notes("", Some("#work"), Some("In Progress"), 10).unwrap();
        assert_eq!(work_hits.len(), 1);
        assert_eq!(work_hits[0].rel_path, "Work/Sprint.md");

        // Punctuation-only query returns empty safely
        assert!(db.search_notes("??? *** ---", None, None, 10).unwrap().is_empty());

        // Delete removes page and FTS5 entry
        db.delete_page_by_rel_path("Work/Sprint.md").unwrap();
        assert!(db.search_notes("Sprint", None, None, 10).unwrap().is_empty());
        assert_eq!(db.get_indexed_mtimes().unwrap().len(), 1);
    }

    #[test]
    fn test_get_workspace_graph_returns_nodes_and_deduped_edges() {
        let dir = tempdir().unwrap();
        let (db, _) = IndexDb::open_or_recover(&dir.path().join("index.db")).unwrap();

        let alpha_raw = "---\ntitle: Alpha\ntags: [work]\n---\nSee [[Beta]].\nAlso [[Beta#Details]].\n";
        let beta_raw = "---\ntitle: Beta\ntags: [work, design]\n---\nStandalone target.\n";
        let tpl_raw = "---\ntitle: Meeting\n---\nTemplate note.\n";

        let alpha_id = db
            .upsert_page(
                "Projects/Alpha.md",
                10,
                alpha_raw.len() as i64,
                &sha256_hex(alpha_raw),
                &parse_note_content("Projects/Alpha.md", alpha_raw),
                false,
            )
            .unwrap();
        let beta_id = db
            .upsert_page(
                "Projects/Beta.md",
                10,
                beta_raw.len() as i64,
                &sha256_hex(beta_raw),
                &parse_note_content("Projects/Beta.md", beta_raw),
                false,
            )
            .unwrap();
        db.upsert_page(
            "Templates/Meeting.md",
            10,
            tpl_raw.len() as i64,
            &sha256_hex(tpl_raw),
            &parse_note_content("Templates/Meeting.md", tpl_raw),
            false,
        )
        .unwrap();

        let graph = db.get_workspace_graph().unwrap();
        assert_eq!(graph.nodes.len(), 2);
        assert_eq!(graph.edges.len(), 1);
        assert_eq!(graph.edges[0].source, alpha_id);
        assert_eq!(graph.edges[0].target, beta_id);
        assert_eq!(graph.edges[0].kind, "wikilink");
        assert_eq!(graph.nodes.iter().find(|n| n.id == alpha_id).unwrap().link_count, 1);
        assert_eq!(graph.nodes.iter().find(|n| n.id == beta_id).unwrap().link_count, 1);
    }
}
