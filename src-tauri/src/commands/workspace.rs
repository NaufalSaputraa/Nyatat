use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Instant, SystemTime};

use chrono::{Local, NaiveDate};
use nyatat_core::db::IndexDb;
use nyatat_core::error::AppError;
use nyatat_core::fs_ops::{
    atomic_write_lf, read_note_raw, resolve_safe_path, scan_workspace_tree, sha256_hex,
};
use nyatat_core::models::{FileTreeNode, HealthDiagnostics, NoteDocument, WorkspaceInfo};
use nyatat_core::parser::parse_note_content;
use serde::{Deserialize, Serialize};
use tauri::Emitter;

use crate::commands::notes::{read_note_impl, strip_md_suffix};
use crate::state::{
    canonical_workspace_root, ensure_main_window, ensure_quick_capture_or_main_window,
    file_meta_ms_size, flatten_tree_files, load_workspace_config, now_utc_rfc3339, run_blocking,
    save_workspace_config_file, workspace_config_exists, workspace_db_path, write_and_index_note,
    AppConfigResponse, AppState, WorkspaceConfig, WorkspaceState,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildIndexResult {
    pub total_pages: usize,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrateTasksResult {
    pub moved_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateInfo {
    pub name: String,
    pub rel_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexProgressPayload {
    pub processed: usize,
    pub total: usize,
    pub done: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsBundle {
    pub generated_at: String,
    pub app_version: String,
    pub os: String,
    pub arch: String,
    pub diagnostics: HealthDiagnostics,
    pub recent_logs: Vec<String>,
}

const MAX_DIAGNOSTIC_ERRORS: usize = 50;
const MAX_DIAGNOSTIC_RECENT_LOGS: usize = 200;
const MAX_DIAGNOSTIC_LOG_LINE_CHARS: usize = 400;

pub fn open_workspace_impl(
    state: &AppState,
    path: &Path,
) -> Result<(Arc<WorkspaceState>, u64, WorkspaceInfo), AppError> {
    let started = Instant::now();
    let canon_root = canonical_workspace_root(path)?;
    let db_path = workspace_db_path(&state.app_cache_root, &canon_root);
    let (db, was_recovered) = IndexDb::open_or_recover(&db_path)?;
    if was_recovered {
        tracing::warn!(
            workspace = %canon_root.display(),
            "Corrupt or mismatched index.db was quarantined and recreated"
        );
    }

    let total_pages = db.get_indexed_mtimes()?.len();
    let ws = Arc::new(WorkspaceState::new(
        canon_root.clone(),
        Arc::new(db),
        &state.app_cache_root,
    ));
    ws.is_indexing.store(true, Ordering::Release);

    let generation = state.indexing_generation.fetch_add(1, Ordering::AcqRel) + 1;
    if let Ok(mut watcher_guard) = state.watcher_handle.lock() {
        *watcher_guard = None;
    }
    {
        let mut guard = state
            .workspace
            .write()
            .map_err(|_| AppError::IoError("Workspace state lock poisoned".to_string()))?;
        *guard = Some(Arc::clone(&ws));
    }

    let mut app_cfg = state.load_app_config();
    app_cfg.last_workspace = Some(canon_root.to_string_lossy().into_owned());
    if workspace_config_exists(&ws) {
        let ws_cfg = load_workspace_config(&ws);
        app_cfg.minimize_to_tray = ws_cfg.minimize_to_tray;
    }
    state
        .minimize_to_tray
        .store(app_cfg.minimize_to_tray, Ordering::Relaxed);
    let _ = state.save_app_config(&app_cfg);

    let info = WorkspaceInfo {
        root_path: canon_root.to_string_lossy().into_owned(),
        name: ws.name.clone(),
        total_pages,
        is_indexing: true,
        indexed_ms: started.elapsed().as_millis() as u64,
    };

    Ok((ws, generation, info))
}

fn index_single_file(ws: &WorkspaceState, rel_path: &str, warn_label: &str) -> bool {
    let Ok(abs_path) = resolve_safe_path(&ws.root, rel_path, true) else {
        return false;
    };
    let Ok((mtime_ms, file_size)) = file_meta_ms_size(&abs_path) else {
        return false;
    };
    match read_note_raw(&abs_path) {
        Ok(raw) => {
            let hash = sha256_hex(&raw);
            let parsed = parse_note_content(rel_path, &raw);
            if let Err(err) =
                ws.db
                    .upsert_page(rel_path, mtime_ms, file_size, &hash, &parsed, true)
            {
                tracing::warn!(rel_path = %rel_path, error = %err, "Failed to upsert note during {warn_label}");
                return false;
            }
            true
        }
        Err(err) => {
            tracing::warn!(rel_path = %rel_path, error = %err, "Skipping note during {warn_label}");
            false
        }
    }
}

/// Runs an incremental `(mtime, size)` diff scan over the workspace, returning total indexed pages.
pub fn run_incremental_scan(
    ws: &WorkspaceState,
    expected_gen: u64,
    gen_counter: &AtomicU64,
    mut on_progress: impl FnMut(usize, usize, bool),
) -> Result<usize, AppError> {
    let tree = scan_workspace_tree(&ws.root)?;
    let mut disk_files = Vec::new();
    flatten_tree_files(&tree, &mut disk_files);

    let disk_set: HashSet<&str> = disk_files.iter().map(String::as_str).collect();
    let indexed = ws.db.get_indexed_mtimes()?;

    for old_rel in indexed.keys() {
        if gen_counter.load(Ordering::Acquire) != expected_gen {
            return Ok(0);
        }
        if !disk_set.contains(old_rel.as_str()) {
            ws.db.delete_page_by_rel_path(old_rel)?;
        }
    }

    let total = disk_files.len();
    if total == 0 {
        ws.is_indexing.store(false, Ordering::Release);
        if gen_counter.load(Ordering::Acquire) == expected_gen {
            on_progress(0, 0, true);
        }
        return Ok(ws.db.get_indexed_mtimes()?.len());
    }
    on_progress(0, total, false);

    for (idx, rel_path) in disk_files.iter().enumerate() {
        if gen_counter.load(Ordering::Acquire) != expected_gen {
            return Ok(0);
        }

        let unchanged = resolve_safe_path(&ws.root, rel_path, true)
            .ok()
            .and_then(|abs| file_meta_ms_size(&abs).ok())
            .is_some_and(|meta| indexed.get(rel_path) == Some(&meta));

        if !unchanged {
            index_single_file(ws, rel_path, "workspace scan");
        }

        let processed = idx + 1;
        if processed % 25 == 0 && processed < total {
            on_progress(processed, total, false);
        }
    }

    ws.is_indexing.store(false, Ordering::Release);
    if gen_counter.load(Ordering::Acquire) == expected_gen {
        on_progress(total, total, true);
    }

    Ok(ws.db.get_indexed_mtimes()?.len())
}

pub fn finish_incremental_scan_cycle(
    ws: &WorkspaceState,
    generation: u64,
    gen_counter: &AtomicU64,
    mut on_progress: impl FnMut(usize, usize, bool),
    mut on_tree_updated: impl FnMut(Vec<FileTreeNode>),
) {
    let res = run_incremental_scan(ws, generation, gen_counter, &mut on_progress);
    let is_current_gen = gen_counter.load(Ordering::Acquire) == generation;
    match res {
        Ok(_) if is_current_gen => {
            if let Ok(tree) = get_workspace_tree_impl(ws) {
                on_tree_updated(tree);
            }
        }
        Ok(_) => {}
        Err(err) => {
            ws.is_indexing.store(false, Ordering::Release);
            tracing::warn!(error = %err, "Background workspace scan failed");
            if is_current_gen {
                on_progress(0, 0, true);
            }
        }
    }
}

fn mark_pinned_nodes(nodes: &mut [FileTreeNode], pinned: &HashSet<String>) {
    for node in nodes {
        if node.is_dir {
            if let Some(children) = node.children.as_deref_mut() {
                mark_pinned_nodes(children, pinned);
            }
        } else if pinned.contains(&node.rel_path) {
            node.is_pinned = Some(true);
        }
    }
}

pub fn get_workspace_tree_impl(ws: &WorkspaceState) -> Result<Vec<FileTreeNode>, AppError> {
    let mut tree = scan_workspace_tree(&ws.root)?;
    let cfg = load_workspace_config(ws);
    if !cfg.pinned_paths.is_empty() {
        let pinned: HashSet<String> = cfg.pinned_paths.into_iter().collect();
        mark_pinned_nodes(&mut tree, &pinned);
    }
    Ok(tree)
}

pub fn rebuild_index_impl(ws: &WorkspaceState) -> Result<RebuildIndexResult, AppError> {
    let started = Instant::now();
    let existing: Vec<String> = ws.db.get_indexed_mtimes()?.into_keys().collect();
    for rel in existing {
        ws.db.delete_page_by_rel_path(&rel)?;
    }

    let tree = scan_workspace_tree(&ws.root)?;
    let mut disk_files = Vec::new();
    flatten_tree_files(&tree, &mut disk_files);

    let mut total_pages = 0usize;
    for rel_path in disk_files {
        if index_single_file(ws, &rel_path, "rebuild_index") {
            total_pages += 1;
        }
    }

    ws.is_indexing.store(false, Ordering::Release);
    Ok(RebuildIndexResult {
        total_pages,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

fn validate_iso_date(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.len() != 10 || NaiveDate::parse_from_str(trimmed, "%Y-%m-%d").is_err() {
        return Err(AppError::InvalidPath(format!(
            "Invalid YYYY-MM-DD date: {raw}"
        )));
    }
    Ok(trimmed.to_string())
}

pub fn open_daily_note_impl(
    ws: &WorkspaceState,
    date: Option<&str>,
) -> Result<NoteDocument, AppError> {
    let date_str = match date.map(str::trim).filter(|s| !s.is_empty()) {
        Some(d) => validate_iso_date(d)?,
        None => Local::now().date_naive().format("%Y-%m-%d").to_string(),
    };
    let rel_path = format!("Daily/{date_str}.md");
    let abs_path = resolve_safe_path(&ws.root, &rel_path, false)?;

    if std::fs::symlink_metadata(&abs_path).is_err() {
        let initial = if let Ok(tpl_abs) = resolve_safe_path(&ws.root, "Templates/Daily.md", true) {
            read_note_raw(&tpl_abs)
                .map(|tpl| {
                    tpl.replace("{{date}}", &date_str)
                        .replace("{{title}}", &date_str)
                })
                .unwrap_or_else(|_| format!("# {date_str}\n\n"))
        } else {
            format!("# {date_str}\n\n")
        };
        write_and_index_note(ws, &rel_path, &abs_path, &initial, false)?;
    }

    read_note_impl(ws, &rel_path)
}

pub fn migrate_incomplete_tasks_impl(
    ws: &WorkspaceState,
    from_date: &str,
    to_date: &str,
) -> Result<MigrateTasksResult, AppError> {
    let from_valid = validate_iso_date(from_date)?;
    let to_valid = validate_iso_date(to_date)?;
    if from_valid == to_valid {
        return Ok(MigrateTasksResult { moved_count: 0 });
    }

    let from_rel = format!("Daily/{from_valid}.md");
    let from_abs = match resolve_safe_path(&ws.root, &from_rel, true) {
        Ok(p) => p,
        Err(AppError::NotFound(_)) => return Ok(MigrateTasksResult { moved_count: 0 }),
        Err(e) => return Err(e),
    };

    let from_raw = read_note_raw(&from_abs)?;
    let from_parsed = parse_note_content(&from_rel, &from_raw);
    let incomplete: Vec<String> = from_parsed
        .tasks
        .into_iter()
        .filter(|t| !t.is_done)
        .map(|t| t.raw_text)
        .collect();
    if incomplete.is_empty() {
        return Ok(MigrateTasksResult { moved_count: 0 });
    }

    let target_doc = open_daily_note_impl(ws, Some(&to_valid))?;
    let target_parsed = parse_note_content(&target_doc.rel_path, &target_doc.raw_content);
    let existing_incomplete: HashSet<String> = target_parsed
        .tasks
        .into_iter()
        .filter(|t| !t.is_done)
        .map(|t| t.raw_text)
        .collect();

    let to_append: Vec<String> = incomplete
        .into_iter()
        .filter(|raw| !existing_incomplete.contains(raw))
        .map(|raw| format!("- [ ] {raw}"))
        .collect();

    if to_append.is_empty() {
        return Ok(MigrateTasksResult { moved_count: 0 });
    }

    let moved_count = to_append.len();
    let mut updated_content = target_doc.raw_content;
    if !updated_content.is_empty() && !updated_content.ends_with('\n') {
        updated_content.push('\n');
    }
    updated_content.push_str(&to_append.join("\n"));
    updated_content.push('\n');

    let target_abs = resolve_safe_path(&ws.root, &target_doc.rel_path, true)?;
    write_and_index_note(ws, &target_doc.rel_path, &target_abs, &updated_content, false)?;

    Ok(MigrateTasksResult { moved_count })
}

pub fn get_app_config_impl(state: &AppState) -> AppConfigResponse {
    let app_cfg = state.load_app_config();
    let workspace_config = state
        .active_workspace_opt()
        .map(|ws| load_workspace_config(&ws));
    AppConfigResponse {
        last_workspace: app_cfg.last_workspace,
        minimize_to_tray: app_cfg.minimize_to_tray,
        language: app_cfg.language,
        workspace_config,
    }
}

pub fn save_workspace_config_impl(
    state: &AppState,
    config: WorkspaceConfig,
) -> Result<(), AppError> {
    let ws = state.active_workspace()?;
    save_workspace_config_file(&ws, &config)?;
    state
        .minimize_to_tray
        .store(config.minimize_to_tray, Ordering::Relaxed);

    let mut app_cfg = state.load_app_config();
    app_cfg.minimize_to_tray = config.minimize_to_tray;
    state.save_app_config(&app_cfg)?;
    Ok(())
}

pub fn list_templates_impl(ws: &WorkspaceState) -> Result<Vec<TemplateInfo>, AppError> {
    let templates_dir = ws.root.join("Templates");
    if !templates_dir.is_dir() {
        return Ok(Vec::new());
    }

    let tree = scan_workspace_tree(&ws.root)?;
    let mut files = Vec::new();
    flatten_tree_files(&tree, &mut files);

    let mut templates: Vec<TemplateInfo> = files
        .into_iter()
        .filter_map(|rel| {
            rel.strip_prefix("Templates/").map(|inner| TemplateInfo {
                name: strip_md_suffix(inner).to_string(),
                rel_path: rel.clone(),
            })
        })
        .collect();
    templates.sort_by_key(|a| a.name.to_lowercase());
    Ok(templates)
}

fn db_sidecar_path(db_path: &Path, suffix: &str) -> PathBuf {
    let mut os = db_path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

fn sum_dir_bytes(dir: &Path) -> u64 {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return 0,
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            total = total.saturating_add(sum_dir_bytes(&path));
        } else if file_type.is_file() {
            if let Ok(meta) = entry.metadata() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

fn latest_log_file(logs_dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(logs_dir).ok()?;
    let mut best: Option<(SystemTime, String, PathBuf)> = None;
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.contains("nyatat") && !name.ends_with(".log") {
            continue;
        }
        let mtime = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let candidate = (mtime, name, entry.path());
        if best
            .as_ref()
            .is_none_or(|cur| (candidate.0, &candidate.1) > (cur.0, &cur.1))
        {
            best = Some(candidate);
        }
    }
    best.map(|(_, _, p)| p)
}

fn replace_root_with_placeholder(mut text: String, root: &Path, placeholder: &str) -> String {
    let raw = root.to_string_lossy().into_owned();
    let slash = raw.replace('\\', "/");
    let backslash = raw.replace('/', "\\");
    let mut variants = vec![raw, slash, backslash];
    variants.sort_by_key(|s| std::cmp::Reverse(s.len()));
    variants.dedup();

    for variant in variants {
        if variant.is_empty() {
            continue;
        }
        while let Some(pos) = text.find(&variant) {
            let mut end = pos + variant.len();
            let rest = &text[end..];
            if rest.starts_with('/') || rest.starts_with('\\') {
                let mut rel_len = 0usize;
                for (idx, ch) in rest.char_indices() {
                    if ch.is_whitespace() || matches!(ch, '"' | '\'' | ',' | ';' | ')' | ']') {
                        break;
                    }
                    rel_len = idx + ch.len_utf8();
                }
                end += rel_len;
                text.replace_range(pos..end, &format!("{placeholder}/<REDACTED_PATH>"));
            } else {
                text.replace_range(pos..end, placeholder);
            }
        }
    }
    text
}

fn redact_prefixed_token(input: &str, prefix: &str, replacement: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(idx) = rest.find(prefix) {
        let before = &rest[..idx];
        let valid_boundary = before
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_' && c != '-');
        let after_prefix = &rest[idx + prefix.len()..];
        let token_len = after_prefix
            .char_indices()
            .take_while(|(_, c)| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
            .last()
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0);
        if valid_boundary && token_len >= 8 {
            out.push_str(before);
            out.push_str(replacement);
            rest = &after_prefix[token_len..];
        } else {
            let step = idx + prefix.len();
            out.push_str(&rest[..step]);
            rest = &rest[step..];
        }
    }
    out.push_str(rest);
    out
}

fn redact_bearer_tokens(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find("bearer ") {
        let start = cursor + rel;
        let after = start + "bearer ".len();
        out.push_str(&input[cursor..after]);
        let token_len = input[after..]
            .char_indices()
            .take_while(|(_, c)| !c.is_whitespace() && !matches!(c, '"' | '\'' | ',' | ';'))
            .last()
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0);
        out.push_str("<REDACTED>");
        cursor = after + token_len;
    }
    out.push_str(&input[cursor..]);
    out
}

fn redact_sensitive_kv_fields(input: &str) -> String {
    const SENSITIVE_KEYS: [&str; 16] = [
        "api_key",
        "apikey",
        "x-goog-api-key",
        "authorization",
        "token",
        "secret",
        "password",
        "key",
        "rel_path",
        "relpath",
        "note_content",
        "disk_content",
        "raw_content",
        "body_markdown",
        "prompt",
        "selection",
    ];
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;

    while i < input.len() {
        let mut matched: Option<(usize, usize)> = None;
        for key in SENSITIVE_KEYS {
            if lower[i..].starts_with(key) {
                let prev_ok = i == 0
                    || !input[..i]
                        .chars()
                        .next_back()
                        .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
                if !prev_ok {
                    continue;
                }
                let after_key = i + key.len();
                let mut sep_end = after_key;
                let rest = &input[after_key..];
                let trimmed_ws = rest.len() - rest.trim_start_matches(' ').len();
                sep_end += trimmed_ws;
                if let Some(sep) = input[sep_end..].chars().next() {
                    if sep == '=' || sep == ':' {
                        sep_end += sep.len_utf8();
                        let after_sep_ws =
                            input[sep_end..].len() - input[sep_end..].trim_start_matches(' ').len();
                        sep_end += after_sep_ws;
                        matched = Some((after_key, sep_end));
                        break;
                    }
                }
            }
        }

        if let Some((_key_end, val_start)) = matched {
            out.push_str(&input[i..val_start]);
            out.push_str("<REDACTED>");
            let val_rest = &input[val_start..];
            let skip = if let Some(quote) = val_rest.chars().next().filter(|c| *c == '"' || *c == '\'') {
                let mut end = quote.len_utf8();
                let mut escaped = false;
                for (idx, ch) in val_rest[end..].char_indices() {
                    if escaped {
                        escaped = false;
                    } else if ch == '\\' {
                        escaped = true;
                    } else if ch == quote {
                        end += idx + ch.len_utf8();
                        break;
                    }
                }
                if end == quote.len_utf8() {
                    val_rest.len()
                } else {
                    end
                }
            } else {
                val_rest
                    .char_indices()
                    .take_while(|(_, c)| !c.is_whitespace() && !matches!(c, ',' | ';' | ')'))
                    .last()
                    .map(|(idx, c)| idx + c.len_utf8())
                    .unwrap_or(0)
            };
            i = val_start + skip;
        } else {
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }

    out
}

fn redact_emails(input: &str) -> String {
    let tokens: Vec<&str> = input.split(' ').collect();
    let mut out_tokens = Vec::with_capacity(tokens.len());
    for tok in tokens {
        if let Some((local, domain)) = tok.split_once('@') {
            let local_clean = local.trim_start_matches(|c: char| !c.is_ascii_alphanumeric());
            let domain_clean = domain.trim_end_matches(|c: char| !c.is_ascii_alphanumeric());
            if !local_clean.is_empty()
                && domain_clean.contains('.')
                && domain_clean.len() >= 3
                && !local_clean.contains('<')
            {
                let prefix_len = local.len() - local_clean.len();
                let suffix_start = domain_clean.len();
                let mut replaced = String::new();
                replaced.push_str(&local[..prefix_len]);
                replaced.push_str("<EMAIL>");
                if suffix_start < domain.len() {
                    replaced.push_str(&domain[suffix_start..]);
                }
                out_tokens.push(replaced);
                continue;
            }
        }
        out_tokens.push(tok.to_string());
    }
    out_tokens.join(" ")
}

fn redact_os_paths(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        // Windows drive path like C:\... or C:/...
        if i + 2 < bytes.len()
            && bytes[i].is_ascii_alphabetic()
            && bytes[i + 1] == b':'
            && (bytes[i + 2] == b'\\' || bytes[i + 2] == b'/')
            && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric())
        {
            out.push_str("<PATH>");
            i += 3;
            while i < bytes.len()
                && !bytes[i].is_ascii_whitespace()
                && !matches!(bytes[i], b'"' | b'\'' | b',' | b';' | b')' | b']')
            {
                i += 1;
            }
            continue;
        }

        // Unix filesystem paths like /Users/..., /home/..., /tmp/..., /var/..., /etc/...
        if bytes[i] == b'/' && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric() && bytes[i - 1] != b':') {
            let rest = &input[i..];
            let unix_roots = [
                "/Users/",
                "/home/",
                "/tmp/",
                "/var/",
                "/etc/",
                "/opt/",
                "/mnt/",
                "/Volumes/",
                "/private/",
                "/root/",
            ];
            if unix_roots.iter().any(|p| rest.starts_with(p)) {
                out.push_str("<PATH>");
                i += 1;
                while i < bytes.len()
                    && !bytes[i].is_ascii_whitespace()
                    && !matches!(bytes[i], b'"' | b'\'' | b',' | b';' | b')' | b']')
                {
                    i += 1;
                }
                continue;
            }
        }

        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn sanitize_log_line(
    line: &str,
    ws_root: &Path,
    cache_root: &Path,
    config_root: &Path,
) -> String {
    let mut s = replace_root_with_placeholder(line.trim().to_string(), ws_root, "<WORKSPACE>");
    s = replace_root_with_placeholder(s, cache_root, "<APP_CACHE>");
    s = replace_root_with_placeholder(s, config_root, "<APP_CONFIG>");
    s = redact_os_paths(&s);
    s = redact_bearer_tokens(&s);
    s = redact_prefixed_token(&s, "sk-", "<REDACTED_KEY>");
    s = redact_prefixed_token(&s, "AIza", "<REDACTED_KEY>");
    s = redact_prefixed_token(&s, "ghp_", "<REDACTED_KEY>");
    s = redact_sensitive_kv_fields(&s);
    s = redact_emails(&s);
    if s.chars().count() > MAX_DIAGNOSTIC_LOG_LINE_CHARS {
        let truncated: String = s.chars().take(MAX_DIAGNOSTIC_LOG_LINE_CHARS).collect();
        format!("{truncated}...")
    } else {
        s
    }
}

fn is_warn_or_error_line(line: &str) -> bool {
    line.contains(" WARN ")
        || line.contains(" ERROR ")
        || line.contains("\tWARN ")
        || line.contains("\tERROR ")
        || line.contains("[WARN]")
        || line.contains("[ERROR]")
}

fn read_sanitized_log_lines(
    cache_root: &Path,
    config_root: &Path,
    ws: &WorkspaceState,
    only_warn_or_error: bool,
    limit: usize,
) -> Vec<String> {
    let logs_dir = cache_root.join("logs");
    let Some(log_path) = latest_log_file(&logs_dir) else {
        return Vec::new();
    };
    let Ok(bytes) = std::fs::read(&log_path) else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&bytes);
    let mut matched: Vec<String> = text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .filter(|line| !only_warn_or_error || is_warn_or_error_line(line))
        .map(|line| sanitize_log_line(line, &ws.root, cache_root, config_root))
        .collect();
    if matched.len() > limit {
        matched.drain(..matched.len() - limit);
    }
    matched
}

pub fn get_health_diagnostics_with_roots(
    cache_root: &Path,
    config_root: &Path,
    ws: &WorkspaceState,
) -> Result<HealthDiagnostics, AppError> {
    let total_pages = ws.db.get_indexed_mtimes()?.len();
    let total_tasks = ws.db.list_all_tasks()?.len();

    let fts_started = Instant::now();
    let _ = ws.db.search_notes("note", None, None, 10)?;
    let fts_latency_ms = fts_started.elapsed().as_millis() as u64;

    let db_path = workspace_db_path(cache_root, &ws.root);
    let index_size_bytes = [
        db_path.clone(),
        db_sidecar_path(&db_path, "-wal"),
        db_sidecar_path(&db_path, "-shm"),
    ]
    .into_iter()
    .map(|p| std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0))
    .sum();

    let root16 = &sha256_hex(&ws.root.to_string_lossy())[..16];
    let snapshot_size_bytes = sum_dir_bytes(&cache_root.join("snapshots").join(root16));
    let last_errors =
        read_sanitized_log_lines(cache_root, config_root, ws, true, MAX_DIAGNOSTIC_ERRORS);

    Ok(HealthDiagnostics {
        total_pages,
        total_tasks,
        index_size_bytes,
        snapshot_size_bytes,
        fts_latency_ms,
        last_errors,
    })
}

pub fn get_health_diagnostics_impl(
    state: &AppState,
    ws: &WorkspaceState,
) -> Result<HealthDiagnostics, AppError> {
    get_health_diagnostics_with_roots(&state.app_cache_root, &state.app_config_root, ws)
}

pub fn export_diagnostics_bundle_with_roots(
    cache_root: &Path,
    config_root: &Path,
    ws: &WorkspaceState,
    dest_path: &Path,
) -> Result<(), AppError> {
    let dest_str = dest_path.to_string_lossy();
    if dest_str.trim().is_empty() || dest_str.contains('\0') {
        return Err(AppError::InvalidPath(
            "Diagnostics destination path cannot be empty".to_string(),
        ));
    }
    if dest_path.is_dir() {
        return Err(AppError::InvalidPath(format!(
            "Diagnostics destination is a directory: {}",
            dest_path.display()
        )));
    }

    let diagnostics = get_health_diagnostics_with_roots(cache_root, config_root, ws)?;
    let recent_logs =
        read_sanitized_log_lines(cache_root, config_root, ws, false, MAX_DIAGNOSTIC_RECENT_LOGS);
    let bundle = DiagnosticsBundle {
        generated_at: now_utc_rfc3339(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        diagnostics,
        recent_logs,
    };
    let json = serde_json::to_string_pretty(&bundle)
        .map_err(|e| AppError::ParseError(format!("Failed to serialize diagnostics bundle: {e}")))?;
    atomic_write_lf(dest_path, &format!("{json}\n"))?;
    Ok(())
}

pub fn export_diagnostics_bundle_impl(
    state: &AppState,
    ws: &WorkspaceState,
    dest_path: &Path,
) -> Result<(), AppError> {
    export_diagnostics_bundle_with_roots(
        &state.app_cache_root,
        &state.app_config_root,
        ws,
        dest_path,
    )
}

#[tauri::command]
pub async fn open_workspace(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
) -> Result<WorkspaceInfo, AppError> {
    ensure_main_window(&window)?;
    let (ws, generation, info) = open_workspace_impl(&state, Path::new(&path))?;
    let gen_counter = Arc::clone(&state.indexing_generation);
    let ws_bg = Arc::clone(&ws);
    let app_for_scan = app.clone();

    if let Ok(mut watcher_guard) = state.watcher_handle.lock() {
        *watcher_guard = None;
    }
    match crate::watcher::start_workspace_watcher(
        app,
        Arc::clone(&ws),
        generation,
        Arc::clone(&gen_counter),
    ) {
        Ok(debouncer) => {
            if gen_counter.load(Ordering::Acquire) == generation {
                if let Ok(mut watcher_guard) = state.watcher_handle.lock() {
                    *watcher_guard = Some(debouncer);
                }
            }
        }
        Err(err) => {
            tracing::warn!(
                workspace = %ws.root.display(),
                error = %err,
                "Failed to start workspace filesystem watcher"
            );
        }
    }

    tokio::task::spawn_blocking(move || {
        finish_incremental_scan_cycle(
            &ws_bg,
            generation,
            &gen_counter,
            |processed, total, done| {
                let _ = app_for_scan.emit(
                    "nyatat://index-progress",
                    IndexProgressPayload {
                        processed,
                        total,
                        done,
                    },
                );
            },
            |tree| {
                let _ = app_for_scan.emit("nyatat://tree-updated", tree);
            },
        );
    });

    Ok(info)
}

#[tauri::command]
pub async fn get_workspace_tree(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<FileTreeNode>, AppError> {
    ensure_quick_capture_or_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || get_workspace_tree_impl(&ws)).await
}

#[tauri::command]
pub async fn rebuild_index(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<RebuildIndexResult, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || rebuild_index_impl(&ws)).await
}

#[tauri::command]
pub async fn open_daily_note(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    date: Option<String>,
) -> Result<NoteDocument, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || open_daily_note_impl(&ws, date.as_deref())).await
}

#[tauri::command]
pub async fn migrate_incomplete_tasks(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    from_date: String,
    to_date: String,
) -> Result<MigrateTasksResult, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || migrate_incomplete_tasks_impl(&ws, &from_date, &to_date)).await
}

#[tauri::command]
pub async fn get_app_config(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<AppConfigResponse, AppError> {
    ensure_main_window(&window)?;
    Ok(get_app_config_impl(&state))
}

#[tauri::command]
pub async fn save_workspace_config(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    config: WorkspaceConfig,
) -> Result<(), AppError> {
    ensure_main_window(&window)?;
    save_workspace_config_impl(&state, config)
}

#[tauri::command]
pub async fn list_templates(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<TemplateInfo>, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || list_templates_impl(&ws)).await
}

#[tauri::command]
pub async fn get_health_diagnostics(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<HealthDiagnostics, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    let cache_root = state.app_cache_root.clone();
    let config_root = state.app_config_root.clone();
    run_blocking(move || get_health_diagnostics_with_roots(&cache_root, &config_root, &ws)).await
}

#[tauri::command]
pub async fn export_diagnostics_bundle(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    dest_path: String,
) -> Result<(), AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    let cache_root = state.app_cache_root.clone();
    let config_root = state.app_config_root.clone();
    run_blocking(move || {
        export_diagnostics_bundle_with_roots(&cache_root, &config_root, &ws, Path::new(&dest_path))
    })
    .await
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    use nyatat_core::fs_ops::atomic_write_lf;

    use super::*;

    static WS_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempEnv {
        base: PathBuf,
        vault: PathBuf,
        state: AppState,
    }

    impl TempEnv {
        fn new() -> Self {
            let seq = WS_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let base = std::env::temp_dir().join(format!(
                "nyatat-ws-test-{}-{}",
                std::process::id(),
                seq
            ));
            let vault = base.join("vault");
            let cache = base.join("cache");
            let config = base.join("config");
            std::fs::create_dir_all(&vault).unwrap();
            let state = AppState::new(cache, config);
            Self { base, vault, state }
        }
    }

    impl Drop for TempEnv {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.base);
        }
    }

    #[test]
    fn test_open_workspace_and_incremental_scan() {
        let env = TempEnv::new();
        atomic_write_lf(&env.vault.join("Notes/Hello.md"), "# Hello\nWorld\n").unwrap();

        let (ws, generation, info) = open_workspace_impl(&env.state, &env.vault).unwrap();
        assert!(info.is_indexing);
        assert_eq!(info.total_pages, 0);

        let mut progress_events = Vec::new();
        let total = run_incremental_scan(
            &ws,
            generation,
            &env.state.indexing_generation,
            |processed, total, done| {
                progress_events.push((processed, total, done));
            },
        )
        .unwrap();

        assert_eq!(total, 1);
        assert!(!ws.is_indexing.load(Ordering::Acquire));
        assert_eq!(progress_events.last().copied(), Some((1, 1, true)));

        let cfg = get_app_config_impl(&env.state);
        assert_eq!(
            cfg.last_workspace.as_deref(),
            Some(ws.root.to_string_lossy().as_ref())
        );
    }

    #[test]
    fn test_open_daily_note_and_migrate_incomplete_tasks() {
        let env = TempEnv::new();
        let (ws, _, _) = open_workspace_impl(&env.state, &env.vault).unwrap();

        atomic_write_lf(
            &ws.root.join("Daily/2026-12-01.md"),
            "# 2026-12-01\n- [ ] Unfinished A\n- [x] Finished B\n- [ ] Unfinished C\n",
        )
        .unwrap();

        let moved = migrate_incomplete_tasks_impl(&ws, "2026-12-01", "2026-12-02").unwrap();
        assert_eq!(moved.moved_count, 2);

        let today = open_daily_note_impl(&ws, Some("2026-12-02")).unwrap();
        assert!(today.raw_content.contains("- [ ] Unfinished A"));
        assert!(today.raw_content.contains("- [ ] Unfinished C"));
        assert!(!today.raw_content.contains("Finished B"));

        // Re-running migration is idempotent
        let moved_again = migrate_incomplete_tasks_impl(&ws, "2026-12-01", "2026-12-02").unwrap();
        assert_eq!(moved_again.moved_count, 0);
    }

    #[test]
    fn test_rebuild_index_templates_and_workspace_config() {
        let env = TempEnv::new();
        atomic_write_lf(&env.vault.join("Templates/Meeting Notes.md"), "# {{title}}\n").unwrap();
        atomic_write_lf(&env.vault.join("Pinned.md"), "# Pinned\n").unwrap();

        let (ws, _, _) = open_workspace_impl(&env.state, &env.vault).unwrap();
        let rebuilt = rebuild_index_impl(&ws).unwrap();
        assert_eq!(rebuilt.total_pages, 2);

        let templates = list_templates_impl(&ws).unwrap();
        assert_eq!(templates.len(), 1);
        assert_eq!(templates[0].name, "Meeting Notes");
        assert_eq!(templates[0].rel_path, "Templates/Meeting Notes.md");

        let ws_cfg = WorkspaceConfig {
            theme: "dark".to_string(),
            minimize_to_tray: false,
            pinned_paths: vec!["Pinned.md".to_string()],
            ..Default::default()
        };
        save_workspace_config_impl(&env.state, ws_cfg).unwrap();

        assert!(!env.state.minimize_to_tray.load(Ordering::Relaxed));
        let app_cfg = get_app_config_impl(&env.state);
        assert!(!app_cfg.minimize_to_tray);
        assert_eq!(app_cfg.workspace_config.unwrap().theme, "dark");

        let tree = get_workspace_tree_impl(&ws).unwrap();
        let pinned_node = tree.iter().find(|n| n.rel_path == "Pinned.md").unwrap();
        assert_eq!(pinned_node.is_pinned, Some(true));
    }

    #[test]
    fn test_background_scan_failure_emits_terminal_progress() {
        let env = TempEnv::new();
        let (ws, generation, info) = open_workspace_impl(&env.state, &env.vault).unwrap();
        assert!(info.is_indexing);

        // Removing the vault directory forces scan_workspace_tree inside run_incremental_scan to fail
        std::fs::remove_dir_all(&env.vault).unwrap();

        let mut progress_events = Vec::new();
        let mut tree_updates = Vec::new();
        finish_incremental_scan_cycle(
            &ws,
            generation,
            &env.state.indexing_generation,
            |processed, total, done| {
                progress_events.push((processed, total, done));
            },
            |tree| {
                tree_updates.push(tree);
            },
        );

        assert!(!ws.is_indexing.load(Ordering::Acquire));
        assert_eq!(progress_events, vec![(0, 0, true)]);
        assert!(tree_updates.is_empty());
    }

    #[test]
    fn test_get_health_diagnostics_reports_fts_latency_and_sizes() {
        let env = TempEnv::new();
        let (ws, _, _) = open_workspace_impl(&env.state, &env.vault).unwrap();

        let task_note = "---\ntitle: Ship v3\nstatus: To Do\n---\n- [ ] Verify diagnostics\n";
        let plain_note = "# Knowledge Base\nSearchable FTS content here.\n";
        let task_abs = ws.root.join("Tasks/Ship v3.md");
        let plain_abs = ws.root.join("Notes/KB.md");
        write_and_index_note(&ws, "Tasks/Ship v3.md", &task_abs, task_note, false).unwrap();
        write_and_index_note(&ws, "Notes/KB.md", &plain_abs, plain_note, false).unwrap();

        // Create a real zstd snapshot so snapshot_size_bytes > 0
        ws.create_snapshot_if_needed(
            "Notes/KB.md",
            plain_note,
            Some(nyatat_core::models::SnapshotReason::Periodic),
        )
        .unwrap();

        // Write a mock tracing log with INFO, WARN, ERROR containing sensitive paths, API keys, and emails
        let logs_dir = env.state.app_cache_root.join("logs");
        std::fs::create_dir_all(&logs_dir).unwrap();
        let log_content = format!(
            "2026-12-08T01:00:00Z  INFO nyatat: workspace opened\n\
             2026-12-08T01:01:00Z  WARN nyatat: failed reading {}\\Notes\\Secret.md with key sk-test-secret-1234567890\n\
             2026-12-08T01:02:00Z ERROR nyatat: auth failed Bearer eyJhbGciOiJIUzI1NiJ9.secret for alice@example.com key=AIzaSyDummySecretKey1234567890\n",
            ws.root.display()
        );
        std::fs::write(logs_dir.join("nyatat.log.2026-12-08"), log_content).unwrap();

        let diag = get_health_diagnostics_impl(&env.state, &ws).unwrap();
        assert_eq!(diag.total_pages, 2);
        assert_eq!(diag.total_tasks, 2);
        assert!(diag.index_size_bytes > 0);
        assert!(diag.snapshot_size_bytes > 0);
        assert!(diag.fts_latency_ms < 5_000);
        assert_eq!(diag.last_errors.len(), 2);

        let joined_errs = diag.last_errors.join("\n");
        assert!(!joined_errs.contains(&ws.root.to_string_lossy().to_string()));
        assert!(!joined_errs.contains("sk-test-secret-1234567890"));
        assert!(!joined_errs.contains("eyJhbGciOiJIUzI1NiJ9"));
        assert!(!joined_errs.contains("alice@example.com"));
        assert!(!joined_errs.contains("AIzaSyDummySecretKey1234567890"));
        assert!(!joined_errs.contains("Secret.md"));

        // Export sanitized bundle and ensure zero note content or secrets leak
        let bundle_path = env.base.join("diag-bundle.json");
        export_diagnostics_bundle_impl(&env.state, &ws, &bundle_path).unwrap();
        let bundle_raw = std::fs::read_to_string(&bundle_path).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&bundle_raw).unwrap();
        assert_eq!(parsed["diagnostics"]["totalPages"], 2);
        assert_eq!(parsed["diagnostics"]["totalTasks"], 2);
        assert!(!bundle_raw.contains("Searchable FTS content here"));
        assert!(!bundle_raw.contains("sk-test-secret-1234567890"));
        assert!(!bundle_raw.contains("alice@example.com"));
        assert!(!bundle_raw.contains("AIzaSyDummySecretKey1234567890"));
    }
}
