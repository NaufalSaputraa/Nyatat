use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{DateTime, SecondsFormat, Utc};
use nyatat_core::db::IndexDb;
use nyatat_core::error::AppError;
use nyatat_core::fs_ops::{
    atomic_write_lf, is_ignored_path, normalize_lf_and_strip_bom, read_note_raw, resolve_safe_path,
    sanitize_filename_stem, scan_workspace_tree, sha256_hex, MAX_NOTE_BYTES,
};
use nyatat_core::integrations::{
    detect_basic_memory_dir, import_basic_memory_dir, setup_antigravity_mcp,
};
use nyatat_core::models::{
    BacklinkItem, FileTreeNode, NoteDocument, SaveNoteResult, SearchHit, TaskItem, ToggleTaskResult,
};
use nyatat_core::parser::{
    apply_frontmatter_patch, flip_inline_task_line, parse_note_content, stitch_doc_save,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const DEFAULT_SEARCH_LIMIT: usize = 50;
const MAX_SEARCH_LIMIT: usize = 500;
const SUPPORTED_PROTOCOL_VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION: &str = "2024-11-05";

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct AppConfigPartial {
    last_workspace: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchNotesArgs {
    #[serde(default)]
    query: String,
    tag: Option<String>,
    status: Option<String>,
    limit: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadNoteArgs {
    rel_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateNoteArgs {
    #[serde(default)]
    folder_rel_path: String,
    title: String,
    #[serde(default)]
    content: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateNoteArgs {
    rel_path: String,
    content: String,
    expected_hash: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateTaskStatusArgs {
    rel_path: String,
    status: String,
    expected_hash: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToggleInlineTaskArgs {
    rel_path: String,
    line_index: usize,
    expected_hash: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListTreeArgs {
    #[serde(default)]
    folder_rel_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GetBacklinksArgs {
    #[serde(default)]
    rel_path: Option<String>,
    #[serde(default)]
    page_id: Option<String>,
}

struct JsonRpcError {
    code: i64,
    message: String,
}

impl JsonRpcError {
    fn invalid_request(message: impl Into<String>) -> Self {
        Self {
            code: -32600,
            message: message.into(),
        }
    }

    fn method_not_found(method: &str) -> Self {
        Self {
            code: -32601,
            message: format!("Method not found: {method}"),
        }
    }

    fn invalid_params(message: impl Into<String>) -> Self {
        Self {
            code: -32602,
            message: message.into(),
        }
    }
}

/// Read-write MCP server sharing `nyatat-core` storage, ignore rules, and SQLite WAL index.
pub struct McpServer {
    pub root: PathBuf,
    pub db: IndexDb,
}

impl McpServer {
    /// Canonicalizes `workspace_dir` and opens its matching `<app_cache_root>/workspaces/<hash16>/index.db`.
    pub fn open(workspace_dir: &Path, app_cache_root: &Path) -> Result<Self, AppError> {
        let canon_root = canonical_workspace_root(workspace_dir)?;
        let db_path = workspace_db_path(app_cache_root, &canon_root);
        let (db, _) = IndexDb::open_or_recover(&db_path)?;
        Ok(Self {
            root: canon_root,
            db,
        })
    }

    /// Reads line-delimited JSON-RPC 2.0 requests from `reader` and writes responses to `writer`.
    pub fn run_stdio<R: BufRead, W: Write>(&self, reader: R, mut writer: W) -> io::Result<()> {
        for line_res in reader.lines() {
            let line = line_res?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(resp_line) = self.handle_json_line(trimmed) {
                writer.write_all(resp_line.as_bytes())?;
                writer.write_all(b"\n")?;
                writer.flush()?;
            }
        }
        Ok(())
    }

    /// Processes a single JSON-RPC 2.0 request/notification line; returns `None` for notifications.
    pub fn handle_json_line(&self, line: &str) -> Option<String> {
        let parsed: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(err) => {
                return Some(json_rpc_err(
                    Value::Null,
                    -32700,
                    &format!("Parse error: {err}"),
                ));
            }
        };

        let Some(obj) = parsed.as_object() else {
            return Some(json_rpc_err(
                Value::Null,
                -32600,
                "Invalid Request: expected JSON object",
            ));
        };

        let id_opt = obj.get("id").cloned();

        if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
            return id_opt
                .or(Some(Value::Null))
                .map(|id| json_rpc_err(id, -32600, "Invalid Request: jsonrpc must be '2.0'"));
        }

        let Some(method) = obj.get("method").and_then(Value::as_str) else {
            return id_opt
                .or(Some(Value::Null))
                .map(|id| json_rpc_err(id, -32600, "Invalid Request: missing string method"));
        };

        let params = obj.get("params").cloned().unwrap_or(Value::Null);

        // Notifications have no `id` field and must never produce a stdout response.
        let id = id_opt?;

        let response = match self.dispatch_request(method, params) {
            Ok(result) => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": result
            }),
            Err(err) => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {
                    "code": err.code,
                    "message": err.message
                }
            }),
        };

        Some(response.to_string())
    }

    fn dispatch_request(&self, method: &str, params: Value) -> Result<Value, JsonRpcError> {
        match method {
            "initialize" => {
                let requested_version = params
                    .get("protocolVersion")
                    .and_then(Value::as_str)
                    .filter(|v| SUPPORTED_PROTOCOL_VERSIONS.contains(v))
                    .unwrap_or(DEFAULT_PROTOCOL_VERSION);
                Ok(json!({
                    "protocolVersion": requested_version,
                    "capabilities": {
                        "tools": {}
                    },
                    "serverInfo": {
                        "name": "nyatat-mcp",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }))
            }
            "notifications/initialized" | "initialized" | "ping" => Ok(json!({})),
            "tools/list" => Ok(json!({ "tools": tool_definitions() })),
            "tools/call" => self.handle_tools_call(params),
            _ => Err(JsonRpcError::method_not_found(method)),
        }
    }

    fn handle_tools_call(&self, params: Value) -> Result<Value, JsonRpcError> {
        let Some(obj) = params.as_object() else {
            return Err(JsonRpcError::invalid_request(
                "tools/call params must be a JSON object",
            ));
        };
        let Some(name) = obj.get("name").and_then(Value::as_str) else {
            return Err(JsonRpcError::invalid_params("Missing tool 'name'"));
        };
        let args = match obj.get("arguments") {
            None | Some(Value::Null) => json!({}),
            Some(v) => v.clone(),
        };

        let result = match name {
            "search_notes" => {
                let parsed: SearchNotesArgs = parse_tool_args(name, args)?;
                serialize_tool_result(self.search_notes(
                    &parsed.query,
                    parsed.tag.as_deref(),
                    parsed.status.as_deref(),
                    parsed.limit,
                ))
            }
            "read_note" => {
                let parsed: ReadNoteArgs = parse_tool_args(name, args)?;
                serialize_tool_result(self.read_note(&parsed.rel_path))
            }
            "create_note" => {
                let parsed: CreateNoteArgs = parse_tool_args(name, args)?;
                serialize_tool_result(self.create_note(
                    &parsed.folder_rel_path,
                    &parsed.title,
                    parsed.content.as_deref(),
                ))
            }
            "update_note" => {
                let parsed: UpdateNoteArgs = parse_tool_args(name, args)?;
                serialize_tool_result(self.update_note(
                    &parsed.rel_path,
                    &parsed.content,
                    parsed.expected_hash.as_deref(),
                ))
            }
            "list_tasks" => serialize_tool_result(self.list_tasks()),
            "update_task_status" => {
                let parsed: UpdateTaskStatusArgs = parse_tool_args(name, args)?;
                serialize_tool_result(self.update_task_status(
                    &parsed.rel_path,
                    &parsed.status,
                    parsed.expected_hash.as_deref(),
                ))
            }
            "toggle_inline_task" => {
                let parsed: ToggleInlineTaskArgs = parse_tool_args(name, args)?;
                serialize_tool_result(self.toggle_inline_task(
                    &parsed.rel_path,
                    parsed.line_index,
                    parsed.expected_hash.as_deref(),
                ))
            }
            "list_tree" => {
                let parsed: ListTreeArgs = parse_tool_args(name, args)?;
                serialize_tool_result(self.list_tree(parsed.folder_rel_path.as_deref()))
            }
            "get_backlinks" => {
                let parsed: GetBacklinksArgs = parse_tool_args(name, args)?;
                serialize_tool_result(
                    self.get_backlinks(parsed.rel_path.as_deref(), parsed.page_id.as_deref()),
                )
            }
            _ => return Err(JsonRpcError::invalid_params(format!("Unknown tool: {name}"))),
        };

        Ok(result)
    }

    pub fn search_notes(
        &self,
        query: &str,
        tag: Option<&str>,
        status: Option<&str>,
        limit: Option<usize>,
    ) -> Result<Vec<SearchHit>, AppError> {
        let effective_limit = limit.unwrap_or(DEFAULT_SEARCH_LIMIT).min(MAX_SEARCH_LIMIT);
        if effective_limit == 0 {
            return Ok(Vec::new());
        }

        // Fetch up to MAX_SEARCH_LIMIT before filtering .nyatatignore hits so ignored rows
        // never reduce the caller's requested non-ignored result count.
        let raw_hits = self
            .db
            .search_notes(query, tag, status, MAX_SEARCH_LIMIT)?;
        Ok(raw_hits
            .into_iter()
            .filter(|hit| !self.is_path_blocked_or_ignored(&hit.rel_path))
            .take(effective_limit)
            .collect())
    }

    pub fn read_note(&self, rel_path: &str) -> Result<NoteDocument, AppError> {
        let abs_path = self.open_existing_note_path(rel_path)?;
        let normalized = read_note_raw(&abs_path)?;
        Ok(build_note_document(rel_path, &abs_path, normalized))
    }

    pub fn create_note(
        &self,
        folder_rel_path: &str,
        title: &str,
        content: Option<&str>,
    ) -> Result<NoteDocument, AppError> {
        let folder_rel = normalize_folder_rel(&self.root, folder_rel_path)?;
        if !folder_rel.is_empty() {
            // Check directory pattern with trailing '/' so rules like `Private/` match before creation.
            if is_ignored_path(&self.root, &format!("{folder_rel}/"))? {
                return Err(AppError::IgnoredPath(format!(
                    "Folder is ignored by .nyatatignore: {folder_rel}"
                )));
            }
            let folder_abs = resolve_safe_path(&self.root, &folder_rel, false)?;
            if std::fs::symlink_metadata(&folder_abs).is_ok() && !folder_abs.is_dir() {
                return Err(AppError::InvalidPath(format!(
                    "Target folder path is a file: {folder_rel}"
                )));
            }
        }

        let trimmed_title = title.trim();
        let stem_input = strip_md_suffix(trimmed_title);
        let (safe_stem, had_illegal) = sanitize_filename_stem(stem_input);
        let display_title = if stem_input.trim().is_empty() {
            safe_stem.clone()
        } else {
            stem_input.trim().to_string()
        };

        let (rel_path, abs_path) = resolve_unique_note_path(&self.root, &folder_rel, &safe_stem)?;
        self.ensure_not_ignored(&rel_path)?;

        let final_content = match content {
            Some(raw) => {
                let normalized = normalize_lf_and_strip_bom(raw.as_bytes())?;
                if normalized.len() > MAX_NOTE_BYTES {
                    return Err(AppError::FileTooLarge {
                        message: format!(
                            "Content for '{rel_path}' ({} bytes) exceeds {} byte limit",
                            normalized.len(),
                            MAX_NOTE_BYTES
                        ),
                        max_bytes: MAX_NOTE_BYTES,
                    });
                }
                if had_illegal {
                    let parsed = parse_note_content(&rel_path, &normalized);
                    let has_title = parsed
                        .frontmatter
                        .get("title")
                        .and_then(Value::as_str)
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);
                    if !has_title {
                        let mut patch = serde_json::Map::new();
                        patch.insert("title".to_string(), Value::String(display_title));
                        let existing_fm = parsed.raw_frontmatter.as_deref().unwrap_or("");
                        let patched_fm = apply_frontmatter_patch(existing_fm, &patch)?;
                        stitch_doc_save(
                            (!patched_fm.is_empty()).then_some(patched_fm.as_str()),
                            &parsed.body_markdown,
                        )
                    } else {
                        normalized
                    }
                } else {
                    normalized
                }
            }
            None => {
                if had_illegal {
                    let mut patch = serde_json::Map::new();
                    patch.insert("title".to_string(), Value::String(display_title));
                    apply_frontmatter_patch("", &patch)?
                } else {
                    String::new()
                }
            }
        };

        self.write_and_index(&rel_path, &abs_path, &final_content)?;
        Ok(build_note_document(&rel_path, &abs_path, final_content))
    }

    pub fn update_note(
        &self,
        rel_path: &str,
        content: &str,
        expected_hash: Option<&str>,
    ) -> Result<SaveNoteResult, AppError> {
        let abs_path = self.open_existing_note_path(rel_path)?;
        if expected_hash.is_some() {
            let disk_raw = read_note_raw(&abs_path)?;
            verify_expected_hash(rel_path, &disk_raw, expected_hash)?;
        }

        let normalized = normalize_lf_and_strip_bom(content.as_bytes())?;
        if normalized.len() > MAX_NOTE_BYTES {
            return Err(AppError::FileTooLarge {
                message: format!(
                    "Content for '{rel_path}' ({} bytes) exceeds {} byte limit",
                    normalized.len(),
                    MAX_NOTE_BYTES
                ),
                max_bytes: MAX_NOTE_BYTES,
            });
        }

        self.write_and_index(rel_path, &abs_path, &normalized)
    }

    pub fn list_tasks(&self) -> Result<Vec<TaskItem>, AppError> {
        let tasks = self.db.list_all_tasks()?;
        Ok(tasks
            .into_iter()
            .filter(|task| !self.is_path_blocked_or_ignored(&task.rel_path))
            .collect())
    }

    pub fn update_task_status(
        &self,
        rel_path: &str,
        status: &str,
        expected_hash: Option<&str>,
    ) -> Result<SaveNoteResult, AppError> {
        let status_trimmed = status.trim();
        if status_trimmed.is_empty() {
            return Err(AppError::ParseError(
                "Task status must not be empty".to_string(),
            ));
        }

        let abs_path = self.open_existing_note_path(rel_path)?;
        let disk_raw = read_note_raw(&abs_path)?;
        verify_expected_hash(rel_path, &disk_raw, expected_hash)?;

        let parsed = parse_note_content(rel_path, &disk_raw);
        let mut patch = serde_json::Map::new();
        patch.insert("status".to_string(), Value::String(status_trimmed.to_string()));
        let existing_fm = parsed.raw_frontmatter.as_deref().unwrap_or("");
        let patched_fm = apply_frontmatter_patch(existing_fm, &patch)?;
        let stitched = stitch_doc_save(
            (!patched_fm.is_empty()).then_some(patched_fm.as_str()),
            &parsed.body_markdown,
        );
        self.write_and_index(rel_path, &abs_path, &stitched)
    }

    pub fn toggle_inline_task(
        &self,
        rel_path: &str,
        line_index: usize,
        expected_hash: Option<&str>,
    ) -> Result<ToggleTaskResult, AppError> {
        let abs_path = self.open_existing_note_path(rel_path)?;
        let disk_raw = read_note_raw(&abs_path)?;
        verify_expected_hash(rel_path, &disk_raw, expected_hash)?;

        let (updated_raw, is_done) = flip_inline_task_line(&disk_raw, line_index)?;
        let saved = self.write_and_index(rel_path, &abs_path, &updated_raw)?;
        Ok(ToggleTaskResult {
            new_content_hash: saved.content_hash,
            is_done,
        })
    }

    pub fn list_tree(&self, folder_rel_path: Option<&str>) -> Result<Vec<FileTreeNode>, AppError> {
        let tree = scan_workspace_tree(&self.root)?;
        let folder = folder_rel_path.map(str::trim).unwrap_or("");
        if folder.is_empty() || folder == "." {
            return Ok(tree);
        }
        let clean = normalize_folder_rel(&self.root, folder)?;
        if is_ignored_path(&self.root, &format!("{clean}/"))? {
            return Err(AppError::IgnoredPath(format!(
                "Folder is ignored by .nyatatignore: {clean}"
            )));
        }
        find_folder_children(&tree, &clean).ok_or_else(|| {
            AppError::NotFound(format!("Folder not found in workspace tree: {clean}"))
        })
    }

    pub fn get_backlinks(
        &self,
        rel_path: Option<&str>,
        page_id: Option<&str>,
    ) -> Result<Vec<BacklinkItem>, AppError> {
        let target_id = if let Some(pid) = page_id.map(str::trim).filter(|s| !s.is_empty()) {
            pid.to_string()
        } else if let Some(rp) = rel_path.map(str::trim).filter(|s| !s.is_empty()) {
            let doc = self.read_note(rp)?;
            doc.id
        } else {
            return Err(AppError::ParseError(
                "get_backlinks requires either 'relPath' or 'pageId'".to_string(),
            ));
        };

        let items = self.db.get_backlinks(&target_id)?;
        Ok(items
            .into_iter()
            .filter(|b| !self.is_path_blocked_or_ignored(&b.source_rel_path))
            .collect())
    }

    fn is_path_blocked_or_ignored(&self, rel_path: &str) -> bool {
        if ensure_note_rel_path(rel_path).is_err() {
            return true;
        }
        is_ignored_path(&self.root, rel_path).unwrap_or(true)
    }

    fn ensure_not_ignored(&self, rel_path: &str) -> Result<(), AppError> {
        ensure_note_rel_path(rel_path)?;
        if is_ignored_path(&self.root, rel_path)? {
            return Err(AppError::IgnoredPath(format!(
                "Path is ignored by .nyatatignore or reserved rules: {rel_path}"
            )));
        }
        Ok(())
    }

    fn open_existing_note_path(&self, rel_path: &str) -> Result<PathBuf, AppError> {
        self.ensure_not_ignored(rel_path)?;
        let abs_path = resolve_safe_path(&self.root, rel_path, true)?;
        if abs_path.is_dir() {
            return Err(AppError::InvalidPath(format!(
                "Path is a directory, not a note: {rel_path}"
            )));
        }
        Ok(abs_path)
    }

    fn write_and_index(
        &self,
        rel_path: &str,
        abs_path: &Path,
        normalized_content: &str,
    ) -> Result<SaveNoteResult, AppError> {
        let content_hash = atomic_write_lf(abs_path, normalized_content)?;
        let (mtime_ms, file_size) = file_meta_ms_size(abs_path)?;
        let parsed = parse_note_content(rel_path, normalized_content);
        let id = self.db.upsert_page(
            rel_path,
            mtime_ms,
            file_size,
            &content_hash,
            &parsed,
            false,
        )?;
        let updated_at =
            extract_updated_at(&parsed.frontmatter, abs_path).unwrap_or_else(now_utc_rfc3339);
        Ok(SaveNoteResult {
            content_hash,
            updated_at,
            id,
        })
    }
}

fn find_folder_children(nodes: &[FileTreeNode], target_rel: &str) -> Option<Vec<FileTreeNode>> {
    for node in nodes {
        if node.is_dir && node.rel_path == target_rel {
            return Some(node.children.clone().unwrap_or_default());
        }
        if let Some(children) = &node.children {
            if let Some(found) = find_folder_children(children, target_rel) {
                return Some(found);
            }
        }
    }
    None
}

fn json_rpc_err(id: Value, code: i64, message: &str) -> String {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message
        }
    })
    .to_string()
}

fn parse_tool_args<T: serde::de::DeserializeOwned>(
    tool: &str,
    args: Value,
) -> Result<T, JsonRpcError> {
    serde_json::from_value(args).map_err(|err| {
        JsonRpcError::invalid_params(format!("Invalid arguments for '{tool}': {err}"))
    })
}

fn serialize_tool_result<T: Serialize>(res: Result<T, AppError>) -> Value {
    match res {
        Ok(payload) => {
            let text = serde_json::to_string(&payload).unwrap_or_else(|_| "null".to_string());
            json!({
                "content": [{ "type": "text", "text": text }],
                "isError": false
            })
        }
        Err(app_err) => {
            let text = serde_json::to_string(&app_err).unwrap_or_else(|_| {
                json!({
                    "code": "IO_ERROR",
                    "message": app_err.to_string()
                })
                .to_string()
            });
            json!({
                "content": [{ "type": "text", "text": text }],
                "isError": true
            })
        }
    }
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "search_notes",
            "description": "Search indexed workspace notes with FTS5 full-text matching and optional tag/status filters (excludes .nyatatignore paths).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Search query string (empty string lists recent/pinned notes)."
                    },
                    "tag": {
                        "type": "string",
                        "description": "Optional tag filter (with or without leading '#')."
                    },
                    "status": {
                        "type": "string",
                        "description": "Optional frontmatter status filter."
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 500,
                        "description": "Maximum number of results to return (default 50, max 500)."
                    }
                },
                "required": ["query"]
            }
        },
        {
            "name": "read_note",
            "description": "Read a markdown note by workspace-relative path, returning parsed frontmatter, body markdown, raw LF content, and SHA-256 contentHash.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "relPath": {
                        "type": "string",
                        "description": "Workspace-relative POSIX path to the note (e.g. 'Notes/Plan.md')."
                    }
                },
                "required": ["relPath"]
            }
        },
        {
            "name": "create_note",
            "description": "Create a new markdown note inside folderRelPath with optional initial content, Windows-safe filename sanitization, collision suffixing, and automatic SQLite indexing.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "folderRelPath": {
                        "type": "string",
                        "description": "Target workspace-relative folder path (empty string '' for workspace root)."
                    },
                    "title": {
                        "type": "string",
                        "description": "Display title and base filename for the new note."
                    },
                    "content": {
                        "type": "string",
                        "description": "Optional initial markdown content (including YAML frontmatter if any)."
                    }
                },
                "required": ["folderRelPath", "title"]
            }
        },
        {
            "name": "update_note",
            "description": "Atomically overwrite an existing markdown note with LF-normalized content and update the search/task index. Optional expectedHash enforces optimistic concurrency.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "relPath": {
                        "type": "string",
                        "description": "Workspace-relative POSIX path to the note."
                    },
                    "content": {
                        "type": "string",
                        "description": "Full updated markdown content (including YAML frontmatter if any)."
                    },
                    "expectedHash": {
                        "type": "string",
                        "description": "Optional SHA-256 hex digest from prior read/write to detect concurrent edits (CONFLICT_DETECTED)."
                    }
                },
                "required": ["relPath", "content"]
            }
        },
        {
            "name": "list_tasks",
            "description": "List all Page Tasks (notes with frontmatter status) and inline checklist tasks across non-ignored workspace notes.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "update_task_status",
            "description": "Patch the YAML frontmatter 'status' key of a note while preserving all other frontmatter keys, write atomically, and re-index.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "relPath": {
                        "type": "string",
                        "description": "Workspace-relative POSIX path to the task note."
                    },
                    "status": {
                        "type": "string",
                        "description": "New status value (e.g. 'To Do', 'In Progress', 'Done')."
                    },
                    "expectedHash": {
                        "type": "string",
                        "description": "Optional SHA-256 hex digest for optimistic conflict detection."
                    }
                },
                "required": ["relPath", "status"]
            }
        },
        {
            "name": "toggle_inline_task",
            "description": "Toggle an inline markdown checklist item ('- [ ] ' <-> '- [x] ') at a 0-based lineIndex, write atomically, and re-index.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "relPath": {
                        "type": "string",
                        "description": "Workspace-relative POSIX path to the note."
                    },
                    "lineIndex": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "0-based line index in the LF-normalized note (including frontmatter lines)."
                    },
                    "expectedHash": {
                        "type": "string",
                        "description": "Optional SHA-256 hex digest for optimistic conflict detection."
                    }
                },
                "required": ["relPath", "lineIndex"]
            }
        },
        {
            "name": "list_tree",
            "description": "List the workspace folder and markdown file tree (respects .nyatatignore).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "folderRelPath": {
                        "type": "string",
                        "description": "Optional workspace-relative folder path to scope the listing."
                    }
                }
            }
        },
        {
            "name": "get_backlinks",
            "description": "List all non-ignored notes that link back to the target note (by relPath or pageId).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "relPath": {
                        "type": "string",
                        "description": "Workspace-relative POSIX path to the target note."
                    },
                    "pageId": {
                        "type": "string",
                        "description": "Explicit page ID (optional alternative to relPath)."
                    }
                }
            }
        }
    ])
}

fn verify_expected_hash(
    rel_path: &str,
    disk_raw: &str,
    expected_hash: Option<&str>,
) -> Result<(), AppError> {
    if let Some(expected) = expected_hash {
        let disk_hash = sha256_hex(disk_raw);
        if disk_hash != expected {
            return Err(AppError::ConflictDetected {
                message: format!(
                    "Conflict detected for '{rel_path}': expected hash {expected}, found {disk_hash}"
                ),
                disk_content: disk_raw.to_string(),
                disk_hash,
            });
        }
    }
    Ok(())
}

fn ensure_note_rel_path(rel_path: &str) -> Result<(), AppError> {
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

fn normalize_folder_rel(root: &Path, folder_rel_path: &str) -> Result<String, AppError> {
    let trimmed = folder_rel_path.trim();
    if trimmed.is_empty() || trimmed == "." {
        return Ok(String::new());
    }
    if trimmed.starts_with('/') || trimmed.contains('\\') || trimmed.contains('\0') {
        return Err(AppError::InvalidPath(format!(
            "Invalid folder relative path: {folder_rel_path}"
        )));
    }
    let clean = trimmed.trim_end_matches('/');
    if clean.is_empty() || clean == "." {
        return Ok(String::new());
    }
    ensure_note_rel_path(clean)?;
    resolve_safe_path(root, clean, false)?;
    Ok(clean.to_string())
}

fn strip_md_suffix(s: &str) -> &str {
    let bytes = s.as_bytes();
    if bytes.len() >= 3 && bytes[bytes.len() - 3..].eq_ignore_ascii_case(b".md") {
        &s[..bytes.len() - 3]
    } else {
        s
    }
}

fn resolve_unique_note_path(
    root: &Path,
    folder_rel: &str,
    stem: &str,
) -> Result<(String, PathBuf), AppError> {
    let mut suffix = 1usize;
    loop {
        let candidate_name = if suffix == 1 {
            format!("{stem}.md")
        } else {
            format!("{stem}-{suffix}.md")
        };
        let rel_path = if folder_rel.is_empty() {
            candidate_name
        } else {
            format!("{folder_rel}/{candidate_name}")
        };
        let abs_path = resolve_safe_path(root, &rel_path, false)?;
        if std::fs::symlink_metadata(&abs_path).is_err() {
            return Ok((rel_path, abs_path));
        }
        suffix += 1;
    }
}

fn file_meta_ms_size(abs_path: &Path) -> Result<(i64, i64), AppError> {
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

fn system_time_to_rfc3339(time: SystemTime) -> String {
    let dt: DateTime<Utc> = time.into();
    dt.to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn now_utc_rfc3339() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn extract_updated_at(
    frontmatter: &serde_json::Map<String, Value>,
    abs_path: &Path,
) -> Option<String> {
    for key in ["updated_at", "updatedAt", "updated"] {
        if let Some(s) = frontmatter
            .get(key)
            .and_then(Value::as_str)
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

fn build_note_document(
    rel_path: &str,
    abs_path: &Path,
    normalized_raw: String,
) -> NoteDocument {
    let content_hash = sha256_hex(&normalized_raw);
    let parsed = parse_note_content(rel_path, &normalized_raw);
    let id = parsed
        .frontmatter
        .get("id")
        .and_then(Value::as_str)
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

/// Canonicalizes a workspace root directory identically to `src-tauri`'s `canonical_workspace_root`.
pub fn canonical_workspace_root(path: &Path) -> Result<PathBuf, AppError> {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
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

    let canon = dunce::canonicalize(path)?;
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

/// Computes `<app_cache_root>/workspaces/<sha256_16(canon_root)>/index.db` matching `src-tauri` 1:1.
pub fn workspace_db_path(app_cache_root: &Path, canon_root: &Path) -> PathBuf {
    let hash = sha256_hex(&canon_root.to_string_lossy());
    let hash16 = &hash[..16];
    app_cache_root
        .join("workspaces")
        .join(hash16)
        .join("index.db")
}

/// Resolves workspace path in priority order:
/// 1. `--workspace <path>` (or `--workspace=<path>`) CLI argument
/// 2. `NYATAT_WORKSPACE` environment variable
/// 3. `lastWorkspace` in `<os_config_dir>/nyatat/app.json`
pub fn resolve_workspace_path_with(
    args: &[String],
    env_workspace: Option<&str>,
    os_config_dir: &Path,
) -> Result<PathBuf, AppError> {
    let mut cli_workspace: Option<String> = None;
    let mut iter = args.iter().skip(1);
    while let Some(arg) = iter.next() {
        if arg == "--workspace" {
            let Some(val) = iter.next() else {
                return Err(AppError::InvalidPath(
                    "Missing path value after --workspace".to_string(),
                ));
            };
            let trimmed = val.trim();
            if trimmed.is_empty() {
                return Err(AppError::InvalidPath(
                    "Empty path value after --workspace".to_string(),
                ));
            }
            cli_workspace = Some(trimmed.to_string());
        } else if let Some(val) = arg.strip_prefix("--workspace=") {
            let trimmed = val.trim();
            if trimmed.is_empty() {
                return Err(AppError::InvalidPath(
                    "Empty path value in --workspace=".to_string(),
                ));
            }
            cli_workspace = Some(trimmed.to_string());
        }
    }

    let chosen_raw = cli_workspace
        .or_else(|| {
            env_workspace
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .or_else(|| {
            let app_json = os_config_dir.join("nyatat").join("app.json");
            std::fs::read_to_string(app_json)
                .ok()
                .and_then(|s| serde_json::from_str::<AppConfigPartial>(&s).ok())
                .and_then(|cfg| cfg.last_workspace)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .ok_or_else(|| {
            AppError::WorkspaceNotOpen(
                "No workspace configured. Pass --workspace <path>, set NYATAT_WORKSPACE, or open a workspace in Nyatat desktop.".to_string(),
            )
        })?;

    canonical_workspace_root(Path::new(&chosen_raw))
}

fn default_os_cache_dir() -> PathBuf {
    dirs::cache_dir().unwrap_or_else(|| std::env::temp_dir().join("nyatat-cache"))
}

fn default_os_config_dir() -> PathBuf {
    dirs::config_dir().unwrap_or_else(|| std::env::temp_dir().join("nyatat-config"))
}

fn default_home_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(std::env::temp_dir)
}

fn print_help() {
    eprintln!(
        "nyatat-cli — Unified CLI & MCP server for Nyatat\n\n\
USAGE:\n\
  nyatat-cli mcp [--workspace <path>]\n\
  nyatat-cli setup [--workspace <path>] [--binary <path>] [--install-rule] [--json]\n\
  nyatat-cli import-basic-memory [--source <path>] [--workspace <path>] [--target-folder <folder>] [--overwrite] [--json]\n\
  nyatat-cli search <query> [--tag <t>] [--status <s>] [--limit <n>] [--workspace <path>] [--json]\n\
  nyatat-cli read <relPath> [--workspace <path>] [--json]\n\
  nyatat-cli write <relPath> [--folder <f>] [--title <t>] [--content <c> | --stdin] [--workspace <path>] [--json]\n\
  nyatat-cli tree [--folder <f>] [--workspace <path>] [--json]\n\
  nyatat-cli tasks [--workspace <path>] [--json]\n\n\
Workspace resolution: --workspace -> NYATAT_WORKSPACE -> <OS Config Dir>/nyatat/app.json (lastWorkspace)."
    );
}

fn parse_flag_value(args: &[String], flag: &str) -> Option<String> {
    let eq_prefix = format!("{flag}=");
    let mut i = 0;
    while i < args.len() {
        if args[i] == flag {
            return args.get(i + 1).cloned();
        }
        if let Some(val) = args[i].strip_prefix(&eq_prefix) {
            return Some(val.to_string());
        }
        i += 1;
    }
    None
}

fn has_flag(args: &[String], flag: &str) -> bool {
    args.iter().any(|a| a == flag)
}

fn positional_arg(args: &[String], flags_with_values: &[&str]) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if flags_with_values.contains(&a.as_str()) {
            i += 2;
            continue;
        }
        if a.starts_with('-') {
            i += 1;
            continue;
        }
        return Some(a.clone());
    }
    None
}

fn open_server_from_args(args: &[String]) -> McpServer {
    let mut full_args = vec!["nyatat".to_string()];
    full_args.extend(args.iter().cloned());
    let env_ws = std::env::var("NYATAT_WORKSPACE").ok();
    let os_config_dir = default_os_config_dir();
    let app_cache_root = default_os_cache_dir().join("nyatat");

    let workspace_root =
        match resolve_workspace_path_with(&full_args, env_ws.as_deref(), &os_config_dir) {
            Ok(path) => path,
            Err(err) => {
                eprintln!("nyatat startup error: {err}");
                std::process::exit(1);
            }
        };

    match McpServer::open(&workspace_root, &app_cache_root) {
        Ok(srv) => srv,
        Err(err) => {
            eprintln!(
                "nyatat failed to open workspace '{}': {err}",
                workspace_root.display()
            );
            std::process::exit(1);
        }
    }
}

fn print_tree_text(nodes: &[FileTreeNode], indent: usize) {
    let pad = "  ".repeat(indent);
    for node in nodes {
        if node.is_dir {
            println!("{pad}{}/", node.name);
            if let Some(children) = &node.children {
                print_tree_text(children, indent + 1);
            }
        } else {
            println!("{pad}{}", node.name);
        }
    }
}

/// Runs the unified CLI entrypoint. When `default_mcp` is true (`nyatat-mcp` binary),
/// invoking with no subcommand or `--workspace` launches the stdio MCP server directly.
pub fn run_cli(default_mcp: bool) {
    let args: Vec<String> = std::env::args().collect();
    let rest = if args.len() > 1 { &args[1..] } else { &[] };

    if rest.is_empty() {
        if default_mcp {
            let server = open_server_from_args(&[]);
            if let Err(err) = server.run_stdio(io::stdin().lock(), io::stdout().lock()) {
                eprintln!("nyatat-mcp I/O error: {err}");
                std::process::exit(1);
            }
        } else {
            print_help();
        }
        return;
    }

    if rest.iter().any(|a| a == "--help" || a == "-h") {
        print_help();
        return;
    }

    let first = rest[0].as_str();
    if default_mcp && (first == "--workspace" || first.starts_with("--workspace=")) {
        let server = open_server_from_args(rest);
        if let Err(err) = server.run_stdio(io::stdin().lock(), io::stdout().lock()) {
            eprintln!("nyatat-mcp I/O error: {err}");
            std::process::exit(1);
        }
        return;
    }

    let sub_args = &rest[1..];
    let as_json = has_flag(sub_args, "--json");

    match first {
        "mcp" => {
            let server = open_server_from_args(sub_args);
            if let Err(err) = server.run_stdio(io::stdin().lock(), io::stdout().lock()) {
                eprintln!("nyatat mcp I/O error: {err}");
                std::process::exit(1);
            }
        }
        "setup" => {
            let home_dir = default_home_dir();
            let bin_path = parse_flag_value(sub_args, "--binary")
                .map(PathBuf::from)
                .or_else(|| std::env::current_exe().ok())
                .unwrap_or_else(|| PathBuf::from("nyatat"));
            let ws_path = parse_flag_value(sub_args, "--workspace").map(PathBuf::from);
            let install_rule = has_flag(sub_args, "--install-rule");

            match setup_antigravity_mcp(&home_dir, &bin_path, ws_path.as_deref(), install_rule) {
                Ok(status) => {
                    if as_json {
                        println!("{}", serde_json::to_string_pretty(&status).unwrap());
                    } else {
                        println!("Configured Antigravity MCP: {}", status.config_path);
                        println!("  binary: {}", status.binary_path.unwrap_or_default());
                        if let Some(ws) = status.configured_workspace {
                            println!("  workspace: {ws}");
                        } else {
                            println!("  workspace: (auto: lastWorkspace from app.json)");
                        }
                        if status.rule_installed {
                            println!("  rule installed: {}", status.rule_path);
                        }
                    }
                }
                Err(err) => {
                    eprintln!("nyatat setup failed: {err}");
                    std::process::exit(1);
                }
            }
        }
        "import-basic-memory" => {
            let home_dir = default_home_dir();
            let source_dir = parse_flag_value(sub_args, "--source")
                .map(PathBuf::from)
                .or_else(|| detect_basic_memory_dir(&home_dir))
                .unwrap_or_else(|| {
                    eprintln!("No basic-memory directory found. Pass --source <path>.");
                    std::process::exit(1);
                });
            let target_folder =
                parse_flag_value(sub_args, "--target-folder").unwrap_or_else(|| "Memory".to_string());
            let overwrite = has_flag(sub_args, "--overwrite");
            let server = open_server_from_args(sub_args);

            match import_basic_memory_dir(
                &source_dir,
                &server.root,
                &server.db,
                &target_folder,
                overwrite,
            ) {
                Ok(res) => {
                    if as_json {
                        println!("{}", serde_json::to_string_pretty(&res).unwrap());
                    } else {
                        println!(
                            "Imported {} notes (skipped {}, errors {}) from {} -> {}/{}",
                            res.imported,
                            res.skipped,
                            res.errors.len(),
                            res.source_path,
                            server.root.display(),
                            res.target_folder
                        );
                        for e in &res.errors {
                            eprintln!("  error: {e}");
                        }
                    }
                }
                Err(err) => {
                    eprintln!("nyatat import-basic-memory failed: {err}");
                    std::process::exit(1);
                }
            }
        }
        "search" => {
            let query = positional_arg(sub_args, &["--tag", "--status", "--limit", "--workspace"])
                .unwrap_or_default();
            let tag = parse_flag_value(sub_args, "--tag");
            let status = parse_flag_value(sub_args, "--status");
            let limit = parse_flag_value(sub_args, "--limit").and_then(|v| v.parse::<usize>().ok());
            let server = open_server_from_args(sub_args);
            match server.search_notes(&query, tag.as_deref(), status.as_deref(), limit) {
                Ok(hits) => {
                    if as_json {
                        println!("{}", serde_json::to_string_pretty(&hits).unwrap());
                    } else {
                        for h in hits {
                            println!("{} — {}", h.rel_path, h.title);
                        }
                    }
                }
                Err(err) => {
                    eprintln!("nyatat search failed: {err}");
                    std::process::exit(1);
                }
            }
        }
        "read" => {
            let Some(rel_path) = positional_arg(sub_args, &["--workspace"]) else {
                eprintln!("Usage: nyatat read <relPath> [--workspace <path>] [--json]");
                std::process::exit(1);
            };
            let server = open_server_from_args(sub_args);
            match server.read_note(&rel_path) {
                Ok(doc) => {
                    if as_json {
                        println!("{}", serde_json::to_string_pretty(&doc).unwrap());
                    } else {
                        print!("{}", doc.raw_content);
                    }
                }
                Err(err) => {
                    eprintln!("nyatat read failed: {err}");
                    std::process::exit(1);
                }
            }
        }
        "write" => {
            let folder = parse_flag_value(sub_args, "--folder").unwrap_or_default();
            let title = parse_flag_value(sub_args, "--title");
            let rel_arg = positional_arg(
                sub_args,
                &["--folder", "--title", "--content", "--workspace"],
            );
            let content = if has_flag(sub_args, "--stdin") {
                let mut buf = String::new();
                if let Err(err) = io::stdin().read_to_string(&mut buf) {
                    eprintln!("Failed to read stdin: {err}");
                    std::process::exit(1);
                }
                Some(buf)
            } else {
                parse_flag_value(sub_args, "--content")
            };

            let server = open_server_from_args(sub_args);
            if let Some(rel_path) = rel_arg {
                if server.open_existing_note_path(&rel_path).is_ok() {
                    let body = content.unwrap_or_default();
                    match server.update_note(&rel_path, &body, None) {
                        Ok(res) => {
                            if as_json {
                                println!("{}", serde_json::to_string_pretty(&res).unwrap());
                            } else {
                                println!("Updated {rel_path}");
                            }
                        }
                        Err(err) => {
                            eprintln!("nyatat write failed: {err}");
                            std::process::exit(1);
                        }
                    }
                    return;
                }
                let (derived_folder, derived_title) = match rel_path.rsplit_once('/') {
                    Some((f, t)) => (f.to_string(), t.to_string()),
                    None => (folder, rel_path),
                };
                match server.create_note(
                    &derived_folder,
                    title.as_deref().unwrap_or(&derived_title),
                    content.as_deref(),
                ) {
                    Ok(doc) => {
                        if as_json {
                            println!("{}", serde_json::to_string_pretty(&doc).unwrap());
                        } else {
                            println!("Created {}", doc.rel_path);
                        }
                    }
                    Err(err) => {
                        eprintln!("nyatat write failed: {err}");
                        std::process::exit(1);
                    }
                }
            } else if let Some(t) = title {
                match server.create_note(&folder, &t, content.as_deref()) {
                    Ok(doc) => {
                        if as_json {
                            println!("{}", serde_json::to_string_pretty(&doc).unwrap());
                        } else {
                            println!("Created {}", doc.rel_path);
                        }
                    }
                    Err(err) => {
                        eprintln!("nyatat write failed: {err}");
                        std::process::exit(1);
                    }
                }
            } else {
                eprintln!("Usage: nyatat write <relPath> [--content <c> | --stdin] OR nyatat write --folder <f> --title <t> [--content <c> | --stdin]");
                std::process::exit(1);
            }
        }
        "tree" => {
            let folder = parse_flag_value(sub_args, "--folder");
            let server = open_server_from_args(sub_args);
            match server.list_tree(folder.as_deref()) {
                Ok(nodes) => {
                    if as_json {
                        println!("{}", serde_json::to_string_pretty(&nodes).unwrap());
                    } else {
                        print_tree_text(&nodes, 0);
                    }
                }
                Err(err) => {
                    eprintln!("nyatat tree failed: {err}");
                    std::process::exit(1);
                }
            }
        }
        "tasks" => {
            let server = open_server_from_args(sub_args);
            match server.list_tasks() {
                Ok(tasks) => {
                    if as_json {
                        println!("{}", serde_json::to_string_pretty(&tasks).unwrap());
                    } else {
                        for t in tasks {
                            println!("[{}] {} ({})", t.status, t.title, t.rel_path);
                        }
                    }
                }
                Err(err) => {
                    eprintln!("nyatat tasks failed: {err}");
                    std::process::exit(1);
                }
            }
        }
        other => {
            eprintln!("Unknown command: {other}\n");
            print_help();
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io::Cursor;
    use std::sync::Arc;

    use nyatat_core::db::IndexDb;
    use nyatat_core::fs_ops::{atomic_write_lf, sha256_hex};
    use nyatat_core::models::{
        BacklinkItem, FileTreeNode, NoteDocument, SaveNoteResult, SearchHit, TaskItem,
        ToggleTaskResult,
    };
    use nyatat_core::parser::parse_note_content;
    use serde_json::json;
    use tempfile::tempdir;

    use super::*;

    fn call_mcp_line(server: &McpServer, req: Value) -> Value {
        let resp_str = server
            .handle_json_line(&req.to_string())
            .expect("request with id must yield JSON-RPC response");
        serde_json::from_str(&resp_str).expect("valid JSON-RPC response")
    }

    fn call_tool_ok<T: serde::de::DeserializeOwned>(
        server: &McpServer,
        id: u64,
        name: &str,
        args: Value,
    ) -> T {
        let resp = call_mcp_line(
            server,
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": {
                    "name": name,
                    "arguments": args
                }
            }),
        );
        assert!(
            resp.get("error").is_none(),
            "unexpected JSON-RPC error: {resp}"
        );
        let result = &resp["result"];
        assert_ne!(
            result["isError"],
            json!(true),
            "expected tool '{name}' success, got error: {result}"
        );
        let text = result["content"][0]["text"]
            .as_str()
            .expect("MCP content[0].text must be string");
        serde_json::from_str(text).expect("valid JSON payload in tool content text")
    }

    fn call_tool_err(server: &McpServer, id: u64, name: &str, args: Value) -> Value {
        let resp = call_mcp_line(
            server,
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": "tools/call",
                "params": {
                    "name": name,
                    "arguments": args
                }
            }),
        );
        assert!(
            resp.get("error").is_none(),
            "expected MCP isError tool result, got JSON-RPC error: {resp}"
        );
        let result = &resp["result"];
        assert_eq!(
            result["isError"],
            json!(true),
            "expected isError: true, got {result}"
        );
        let text = result["content"][0]["text"]
            .as_str()
            .expect("MCP error content[0].text must be string");
        serde_json::from_str(text).expect("serialized AppError JSON in tool error text")
    }

    #[test]
    fn test_mcp_tools_respect_nyatatignore_and_symlink_escape() {
        let base = tempdir().unwrap();
        let vault = base.path().join("vault");
        let outside = base.path().join("outside");
        let cache = base.path().join("cache");
        fs::create_dir_all(&vault).unwrap();
        fs::create_dir_all(&outside).unwrap();

        fs::write(vault.join(".nyatatignore"), "Private/\n*.secret.md\n").unwrap();

        let secret_content =
            "---\ntitle: Top Secret\nstatus: To Do\n---\n- [ ] Hidden secret task\n";
        atomic_write_lf(&vault.join("Private/Secret.md"), secret_content).unwrap();

        let draft_secret = "# Draft Secret\nShould never appear in search secret results.\n";
        atomic_write_lf(&vault.join("Notes/draft.secret.md"), draft_secret).unwrap();

        let public_content = "---\ntitle: Public Plan\nstatus: To Do\ntags: [work]\n---\nPublic roadmap mentioning secret keyword for filtering check.\n- [ ] Public task item\n";
        atomic_write_lf(&vault.join("Notes/Public.md"), public_content).unwrap();

        atomic_write_lf(&outside.join("outside.md"), "# Outside Secret\n").unwrap();

        let link_path = vault.join("escape_dir");
        #[cfg(windows)]
        let link_created = std::os::windows::fs::symlink_dir(&outside, &link_path).is_ok()
            || std::process::Command::new("cmd")
                .args([
                    "/C",
                    "mklink",
                    "/J",
                    &link_path.to_string_lossy(),
                    &outside.to_string_lossy(),
                ])
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false);
        #[cfg(unix)]
        let link_created = std::os::unix::fs::symlink(&outside, &link_path).is_ok();

        let server = McpServer::open(&vault, &cache).unwrap();

        for (rel, raw) in [
            ("Private/Secret.md", secret_content),
            ("Notes/draft.secret.md", draft_secret),
            ("Notes/Public.md", public_content),
        ] {
            let hash = sha256_hex(raw);
            let parsed = parse_note_content(rel, raw);
            server
                .db
                .upsert_page(rel, 1000, raw.len() as i64, &hash, &parsed, false)
                .unwrap();
        }

        let err_read_ignored = call_tool_err(
            &server,
            1,
            "read_note",
            json!({ "relPath": "Private/Secret.md" }),
        );
        assert_eq!(err_read_ignored["code"], "IGNORED_PATH");

        let err_read_glob = call_tool_err(
            &server,
            2,
            "read_note",
            json!({ "relPath": "Notes/draft.secret.md" }),
        );
        assert_eq!(err_read_glob["code"], "IGNORED_PATH");

        let err_update_ignored = call_tool_err(
            &server,
            3,
            "update_note",
            json!({ "relPath": "Private/Secret.md", "content": "Overwritten" }),
        );
        assert_eq!(err_update_ignored["code"], "IGNORED_PATH");
        assert_eq!(
            fs::read_to_string(vault.join("Private/Secret.md")).unwrap(),
            secret_content
        );

        let err_create_ignored = call_tool_err(
            &server,
            4,
            "create_note",
            json!({ "folderRelPath": "Private", "title": "Leak" }),
        );
        assert_eq!(err_create_ignored["code"], "IGNORED_PATH");
        assert!(!vault.join("Private/Leak.md").exists());

        let err_status_ignored = call_tool_err(
            &server,
            5,
            "update_task_status",
            json!({ "relPath": "Private/Secret.md", "status": "Done" }),
        );
        assert_eq!(err_status_ignored["code"], "IGNORED_PATH");

        let err_toggle_ignored = call_tool_err(
            &server,
            6,
            "toggle_inline_task",
            json!({ "relPath": "Private/Secret.md", "lineIndex": 4 }),
        );
        assert_eq!(err_toggle_ignored["code"], "IGNORED_PATH");

        let err_assets = call_tool_err(
            &server,
            7,
            "read_note",
            json!({ "relPath": "assets/hidden.md" }),
        );
        assert_eq!(err_assets["code"], "IGNORED_PATH");

        let err_traversal = call_tool_err(
            &server,
            8,
            "read_note",
            json!({ "relPath": "../outside/outside.md" }),
        );
        assert_eq!(err_traversal["code"], "INVALID_PATH");

        if link_created {
            let err_symlink = call_tool_err(
                &server,
                9,
                "read_note",
                json!({ "relPath": "escape_dir/outside.md" }),
            );
            assert_eq!(err_symlink["code"], "SYMLINK_ESCAPE");

            let err_symlink_write = call_tool_err(
                &server,
                10,
                "update_note",
                json!({ "relPath": "escape_dir/outside.md", "content": "pwned" }),
            );
            assert_eq!(err_symlink_write["code"], "SYMLINK_ESCAPE");
        }

        let hits: Vec<SearchHit> = call_tool_ok(
            &server,
            11,
            "search_notes",
            json!({ "query": "secret", "limit": 20 }),
        );
        let hit_paths: Vec<&str> = hits.iter().map(|h| h.rel_path.as_str()).collect();
        assert_eq!(hit_paths, vec!["Notes/Public.md"]);

        let tasks: Vec<TaskItem> = call_tool_ok(&server, 12, "list_tasks", json!({}));
        assert!(tasks.iter().all(|t| !t.rel_path.starts_with("Private/")));
        assert!(tasks.iter().any(|t| t.rel_path == "Notes/Public.md"));
    }

    #[test]
    fn test_mcp_concurrent_wal_with_second_connection() {
        let base = tempdir().unwrap();
        let vault = base.path().join("vault");
        let cache = base.path().join("cache");
        fs::create_dir_all(&vault).unwrap();

        let server = Arc::new(McpServer::open(&vault, &cache).unwrap());
        let canon_root = canonical_workspace_root(&vault).unwrap();
        let db_path = workspace_db_path(&cache, &canon_root);
        let (desktop_db, _) = IndexDb::open_or_recover(&db_path).unwrap();
        let desktop_db = Arc::new(desktop_db);

        let target_raw = "# Shared Target\nInitial target.\n";
        atomic_write_lf(&vault.join("Shared Target.md"), target_raw).unwrap();
        let target_id = desktop_db
            .upsert_page(
                "Shared Target.md",
                1,
                target_raw.len() as i64,
                &sha256_hex(target_raw),
                &parse_note_content("Shared Target.md", target_raw),
                false,
            )
            .unwrap();

        let rounds = 20usize;
        let server_ref = Arc::clone(&server);
        let vault_for_desktop = canon_root.clone();
        let desktop_ref = Arc::clone(&desktop_db);

        std::thread::scope(|scope| {
            let t_mcp = scope.spawn(move || {
                for i in 0..rounds {
                    let created: NoteDocument = call_tool_ok(
                        &server_ref,
                        (i * 4 + 1) as u64,
                        "create_note",
                        json!({
                            "folderRelPath": "McpNotes",
                            "title": format!("McpItem {i}")
                        }),
                    );

                    let body = format!(
                        "---\ntitle: McpItem {i}\nstatus: To Do\n---\nKeyword walprobe_{i}\n- [ ] Task {i}\n"
                    );
                    let updated: SaveNoteResult = call_tool_ok(
                        &server_ref,
                        (i * 4 + 2) as u64,
                        "update_note",
                        json!({
                            "relPath": created.rel_path,
                            "content": body,
                            "expectedHash": created.content_hash
                        }),
                    );

                    let toggled: ToggleTaskResult = call_tool_ok(
                        &server_ref,
                        (i * 4 + 3) as u64,
                        "toggle_inline_task",
                        json!({
                            "relPath": created.rel_path,
                            "lineIndex": 5,
                            "expectedHash": updated.content_hash
                        }),
                    );
                    assert!(toggled.is_done);

                    let _hits: Vec<SearchHit> = call_tool_ok(
                        &server_ref,
                        (i * 4 + 4) as u64,
                        "search_notes",
                        json!({ "query": "walprobe", "limit": 50 }),
                    );
                }
            });

            let t_desktop = scope.spawn(move || {
                for i in 0..rounds {
                    let rel = format!("DesktopNotes/Desk_{i}.md");
                    let raw = format!(
                        "---\ntitle: Desk {i}\nstatus: In Progress\n---\nDesktop link [[Shared Target]] token deskprobe_{i}\n"
                    );
                    let hash = atomic_write_lf(&vault_for_desktop.join(&rel), &raw).unwrap();
                    let parsed = parse_note_content(&rel, &raw);
                    desktop_ref
                        .upsert_page(
                            &rel,
                            1000 + i as i64,
                            raw.len() as i64,
                            &hash,
                            &parsed,
                            false,
                        )
                        .unwrap();

                    let _ = desktop_ref.search_notes("deskprobe", None, None, 20).unwrap();
                    let _ = desktop_ref.list_all_tasks().unwrap();
                }
            });

            t_mcp.join().expect("MCP worker thread must not panic");
            t_desktop.join().expect("Desktop worker thread must not panic");
        });

        let mcp_sees_desktop: Vec<SearchHit> = call_tool_ok(
            &server,
            9001,
            "search_notes",
            json!({ "query": "deskprobe_19", "limit": 10 }),
        );
        assert_eq!(mcp_sees_desktop.len(), 1);
        assert_eq!(mcp_sees_desktop[0].rel_path, "DesktopNotes/Desk_19.md");

        let desktop_sees_mcp = desktop_db
            .search_notes("walprobe_19", None, None, 10)
            .unwrap();
        assert_eq!(desktop_sees_mcp.len(), 1);
        assert_eq!(desktop_sees_mcp[0].rel_path, "McpNotes/McpItem 19.md");

        let backlinks = desktop_db.get_backlinks(&target_id).unwrap();
        assert_eq!(backlinks.len(), rounds);
    }

    #[test]
    fn test_workspace_resolution_order_and_stdio_all_9_tools() {
        let base = tempdir().unwrap();
        let cli_ws = base.path().join("cli_ws");
        let env_ws = base.path().join("env_ws");
        let cfg_ws = base.path().join("cfg_ws");
        let config_root = base.path().join("config");
        let cache_root = base.path().join("cache");

        fs::create_dir_all(&cli_ws).unwrap();
        fs::create_dir_all(&env_ws).unwrap();
        fs::create_dir_all(&cfg_ws).unwrap();
        fs::create_dir_all(config_root.join("nyatat")).unwrap();

        fs::write(
            config_root.join("nyatat/app.json"),
            json!({ "lastWorkspace": cfg_ws.to_string_lossy() }).to_string(),
        )
        .unwrap();

        let resolved_cli = resolve_workspace_path_with(
            &[
                "nyatat-mcp".into(),
                "--workspace".into(),
                cli_ws.to_string_lossy().into_owned(),
            ],
            Some(&env_ws.to_string_lossy()),
            &config_root,
        )
        .unwrap();
        assert_eq!(resolved_cli, canonical_workspace_root(&cli_ws).unwrap());

        let resolved_env = resolve_workspace_path_with(
            &["nyatat-mcp".into()],
            Some(&env_ws.to_string_lossy()),
            &config_root,
        )
        .unwrap();
        assert_eq!(resolved_env, canonical_workspace_root(&env_ws).unwrap());

        let resolved_cfg =
            resolve_workspace_path_with(&["nyatat-mcp".into()], None, &config_root).unwrap();
        assert_eq!(resolved_cfg, canonical_workspace_root(&cfg_ws).unwrap());

        let server = McpServer::open(&cli_ws, &cache_root).unwrap();
        let input = [
            json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05"}}).to_string(),
            json!({"jsonrpc": "2.0", "method": "notifications/initialized"}).to_string(),
            json!({"jsonrpc": "2.0", "id": 2, "method": "ping"}).to_string(),
            json!({"jsonrpc": "2.0", "id": 3, "method": "tools/list"}).to_string(),
        ]
        .join("\n")
            + "\n";

        let mut output = Vec::new();
        server
            .run_stdio(Cursor::new(input.as_bytes()), &mut output)
            .unwrap();
        let out_str = String::from_utf8(output).unwrap();
        let lines: Vec<Value> = out_str
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0]["id"], 1);
        assert_eq!(lines[0]["result"]["serverInfo"]["name"], "nyatat-mcp");
        assert_eq!(lines[1]["id"], 2);
        assert_eq!(lines[1]["result"], json!({}));
        let tool_names: Vec<&str> = lines[2]["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        assert_eq!(
            tool_names,
            vec![
                "search_notes",
                "read_note",
                "create_note",
                "update_note",
                "list_tasks",
                "update_task_status",
                "toggle_inline_task",
                "list_tree",
                "get_backlinks",
            ]
        );

        let created: NoteDocument = call_tool_ok(
            &server,
            10,
            "create_note",
            json!({ "folderRelPath": "Tasks", "title": "Ship MCP" }),
        );
        assert_eq!(created.rel_path, "Tasks/Ship MCP.md");

        let with_fm =
            "---\ntitle: Ship MCP\nstatus: To Do\ncustom_key: keep-me\n---\n- [ ] Write stdio loop\n";
        let saved: SaveNoteResult = call_tool_ok(
            &server,
            11,
            "update_note",
            json!({
                "relPath": "Tasks/Ship MCP.md",
                "content": with_fm,
                "expectedHash": created.content_hash
            }),
        );

        let conflict = call_tool_err(
            &server,
            12,
            "update_note",
            json!({
                "relPath": "Tasks/Ship MCP.md",
                "content": "stale",
                "expectedHash": "0000"
            }),
        );
        assert_eq!(conflict["code"], "CONFLICT_DETECTED");

        let status_res: SaveNoteResult = call_tool_ok(
            &server,
            13,
            "update_task_status",
            json!({
                "relPath": "Tasks/Ship MCP.md",
                "status": "Done",
                "expectedHash": saved.content_hash
            }),
        );

        let toggle_res: ToggleTaskResult = call_tool_ok(
            &server,
            14,
            "toggle_inline_task",
            json!({
                "relPath": "Tasks/Ship MCP.md",
                "lineIndex": 5,
                "expectedHash": status_res.content_hash
            }),
        );
        assert!(toggle_res.is_done);

        let doc: NoteDocument = call_tool_ok(
            &server,
            15,
            "read_note",
            json!({ "relPath": "Tasks/Ship MCP.md" }),
        );
        assert_eq!(
            doc.frontmatter.get("status").and_then(|v| v.as_str()),
            Some("Done")
        );
        assert_eq!(
            doc.frontmatter.get("custom_key").and_then(|v| v.as_str()),
            Some("keep-me")
        );
        assert!(doc.raw_content.contains("- [x] Write stdio loop"));

        let tasks: Vec<TaskItem> = call_tool_ok(&server, 16, "list_tasks", json!({}));
        assert_eq!(tasks.len(), 2);

        // create_note with initial content + list_tree + get_backlinks
        let target: NoteDocument = call_tool_ok(
            &server,
            17,
            "create_note",
            json!({
                "folderRelPath": "Memory",
                "title": "Architecture",
                "content": "# Architecture\nCore design note.\n"
            }),
        );
        assert!(target.raw_content.contains("Core design note."));

        let _linker: NoteDocument = call_tool_ok(
            &server,
            18,
            "create_note",
            json!({
                "folderRelPath": "Memory",
                "title": "Decision",
                "content": "See [[Architecture]] for details.\n"
            }),
        );

        let tree: Vec<FileTreeNode> = call_tool_ok(
            &server,
            19,
            "list_tree",
            json!({ "folderRelPath": "Memory" }),
        );
        assert_eq!(tree.len(), 2);

        let backlinks: Vec<BacklinkItem> = call_tool_ok(
            &server,
            20,
            "get_backlinks",
            json!({ "relPath": "Memory/Architecture.md" }),
        );
        assert_eq!(backlinks.len(), 1);
        assert_eq!(backlinks[0].source_rel_path, "Memory/Decision.md");
    }

    #[test]
    fn test_mcp_protocol_errors_and_edge_cases() {
        let base = tempdir().unwrap();
        let vault = base.path().join("vault");
        let empty_cfg = base.path().join("empty_cfg");
        let cache = base.path().join("cache");
        fs::create_dir_all(&vault).unwrap();
        fs::create_dir_all(&empty_cfg).unwrap();

        let resolved_eq = resolve_workspace_path_with(
            &[
                "nyatat-mcp".into(),
                format!("--workspace={}", vault.to_string_lossy()),
            ],
            None,
            &empty_cfg,
        )
        .unwrap();
        assert_eq!(resolved_eq, canonical_workspace_root(&vault).unwrap());

        assert!(matches!(
            resolve_workspace_path_with(&["nyatat-mcp".into()], None, &empty_cfg),
            Err(AppError::WorkspaceNotOpen(_))
        ));

        let server = McpServer::open(&vault, &cache).unwrap();

        let parse_err: Value =
            serde_json::from_str(&server.handle_json_line("{not valid json").unwrap()).unwrap();
        assert_eq!(parse_err["error"]["code"], -32700);
        assert_eq!(parse_err["id"], Value::Null);

        let method_err = call_mcp_line(
            &server,
            json!({"jsonrpc": "2.0", "id": 1, "method": "unknown/method"}),
        );
        assert_eq!(method_err["error"]["code"], -32601);

        let unknown_tool = call_mcp_line(
            &server,
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "delete_everything", "arguments": {} }
            }),
        );
        assert_eq!(unknown_tool["error"]["code"], -32602);

        let bad_args = call_mcp_line(
            &server,
            json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "read_note", "arguments": {} }
            }),
        );
        assert_eq!(bad_args["error"]["code"], -32602);

        let illegal_doc: NoteDocument = call_tool_ok(
            &server,
            4,
            "create_note",
            json!({ "folderRelPath": "", "title": "Review: Q4?" }),
        );
        assert_eq!(illegal_doc.rel_path, "Review - Q4.md");
        assert_eq!(illegal_doc.title, "Review: Q4?");

        let dup1: NoteDocument = call_tool_ok(
            &server,
            5,
            "create_note",
            json!({ "folderRelPath": "Notes", "title": "Plain" }),
        );
        let dup2: NoteDocument = call_tool_ok(
            &server,
            6,
            "create_note",
            json!({ "folderRelPath": "Notes", "title": "Plain" }),
        );
        assert_eq!(dup1.rel_path, "Notes/Plain.md");
        assert_eq!(dup2.rel_path, "Notes/Plain-2.md");

        let updated: SaveNoteResult = call_tool_ok(
            &server,
            7,
            "update_note",
            json!({ "relPath": "Notes/Plain.md", "content": "# Heading\nBody line\n" }),
        );
        assert!(!updated.content_hash.is_empty());

        let status_added: SaveNoteResult = call_tool_ok(
            &server,
            8,
            "update_task_status",
            json!({ "relPath": "Notes/Plain.md", "status": "In Progress" }),
        );
        let plain_after: NoteDocument = call_tool_ok(
            &server,
            9,
            "read_note",
            json!({ "relPath": "Notes/Plain.md" }),
        );
        assert_eq!(
            plain_after.frontmatter.get("status").and_then(|v| v.as_str()),
            Some("In Progress")
        );
        assert_eq!(plain_after.body_markdown, "# Heading\nBody line\n");

        let empty_status = call_tool_err(
            &server,
            10,
            "update_task_status",
            json!({
                "relPath": "Notes/Plain.md",
                "status": "   ",
                "expectedHash": status_added.content_hash
            }),
        );
        assert_eq!(empty_status["code"], "PARSE_ERROR");

        let bad_line = call_tool_err(
            &server,
            11,
            "toggle_inline_task",
            json!({ "relPath": "Notes/Plain.md", "lineIndex": 0 }),
        );
        assert_eq!(bad_line["code"], "INVALID_LINE_TASK");

        let filtered: Vec<SearchHit> = call_tool_ok(
            &server,
            12,
            "search_notes",
            json!({ "query": "", "status": "In Progress", "limit": 10 }),
        );
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].rel_path, "Notes/Plain.md");

        let zero_limit: Vec<SearchHit> = call_tool_ok(
            &server,
            13,
            "search_notes",
            json!({ "query": "Heading", "limit": 0 }),
        );
        assert!(zero_limit.is_empty());
    }
}
