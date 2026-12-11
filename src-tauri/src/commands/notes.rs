use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use chrono::Local;
use nyatat_core::error::AppError;
use nyatat_core::fs_ops::{
    atomic_rename_file, atomic_write_lf, is_ignored_path, normalize_lf_and_strip_bom,
    read_note_raw, resolve_safe_path, sanitize_filename_stem, scan_workspace_tree, sha256_hex,
    trash_path,
};
use nyatat_core::models::{NoteDocument, SaveNoteResult, SnapshotReason};
use nyatat_core::parser::{
    apply_frontmatter_patch, parse_note_content, rewrite_wikilinks_in_markdown, stitch_doc_save,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::ipc::InvokeBody;

use crate::state::{
    build_note_document, ensure_main_window, ensure_note_rel_path, flatten_tree_files,
    index_note_content, run_blocking, write_and_index_note, AppState, WorkspaceState,
};

pub const MAX_ASSET_BYTES: usize = 52_428_800;
const ASSET_RETRY_DELAYS_MS: [u64; 5] = [20, 30, 40, 50, 50];
static TEMP_ASSET_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameResult {
    pub new_rel_path: String,
    pub updated_links: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAssetResult {
    pub rel_path: String,
    pub asset_url: String,
}

pub(crate) fn strip_md_suffix(s: &str) -> &str {
    let bytes = s.as_bytes();
    if bytes.len() >= 3 && bytes[bytes.len() - 3..].eq_ignore_ascii_case(b".md") {
        &s[..bytes.len() - 3]
    } else {
        s
    }
}

pub(crate) fn rel_stem(rel_path: &str) -> &str {
    let file_name = rel_path
        .rsplit_once('/')
        .map(|(_, f)| f)
        .unwrap_or(rel_path);
    strip_md_suffix(file_name)
}

fn normalize_folder_rel(folder_rel_path: &str) -> Result<String, AppError> {
    let trimmed = folder_rel_path.trim().trim_matches('/');
    if trimmed.is_empty() || trimmed == "." {
        return Ok(String::new());
    }
    ensure_note_rel_path(trimmed)?;
    Ok(trimmed.to_string())
}

/// Finds a collision-free `.md` path (`stem.md`, `stem-2.md`, ...) inside `folder_rel`.
/// Returns `(rel_path, abs_path, had_collision)`.
pub(crate) fn resolve_unique_note_path(
    root: &Path,
    folder_rel: &str,
    stem: &str,
) -> Result<(String, PathBuf, bool), AppError> {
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
            return Ok((rel_path, abs_path, suffix > 1));
        }
        suffix += 1;
    }
}

pub(crate) fn mutate_note_properties_with_disk_check(
    ws: &WorkspaceState,
    rel_path: &str,
    expected_hash: &str,
    patch: &serde_json::Map<String, serde_json::Value>,
) -> Result<SaveNoteResult, AppError> {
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

    let parsed = parse_note_content(rel_path, &disk_raw);
    let patched_fm = apply_frontmatter_patch(parsed.raw_frontmatter.as_deref().unwrap_or(""), patch)?;
    let new_content = stitch_doc_save(
        (!patched_fm.is_empty()).then_some(patched_fm.as_str()),
        &parsed.body_markdown,
    );
    write_and_index_note(ws, rel_path, &abs_path, &new_content, false)
}

pub fn read_note_impl(ws: &WorkspaceState, rel_path: &str) -> Result<NoteDocument, AppError> {
    ensure_note_rel_path(rel_path)?;
    let abs_path = resolve_safe_path(&ws.root, rel_path, true)?;
    if abs_path.is_dir() {
        return Err(AppError::InvalidPath(format!(
            "Path is a directory, not a note: {rel_path}"
        )));
    }
    let normalized = read_note_raw(&abs_path)?;
    Ok(build_note_document(rel_path, &abs_path, normalized))
}

pub fn save_note_impl(
    ws: &WorkspaceState,
    rel_path: &str,
    expected_hash: &str,
    body_markdown: Option<&str>,
    raw_content: Option<&str>,
    properties: Option<&serde_json::Map<String, serde_json::Value>>,
    snapshot_reason: Option<SnapshotReason>,
) -> Result<SaveNoteResult, AppError> {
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

    let new_content = if let Some(raw) = raw_content {
        let norm_raw = normalize_lf_and_strip_bom(raw.as_bytes())?;
        if let Some(patch) = properties.filter(|p| !p.is_empty()) {
            let parsed = parse_note_content(rel_path, &norm_raw);
            let patched_fm =
                apply_frontmatter_patch(parsed.raw_frontmatter.as_deref().unwrap_or(""), patch)?;
            stitch_doc_save(
                (!patched_fm.is_empty()).then_some(patched_fm.as_str()),
                &parsed.body_markdown,
            )
        } else {
            norm_raw
        }
    } else if let Some(body) = body_markdown {
        let norm_body = normalize_lf_and_strip_bom(body.as_bytes())?;
        let parsed_disk = parse_note_content(rel_path, &disk_raw);
        if let Some(patch) = properties.filter(|p| !p.is_empty()) {
            let patched_fm = apply_frontmatter_patch(
                parsed_disk.raw_frontmatter.as_deref().unwrap_or(""),
                patch,
            )?;
            stitch_doc_save(
                (!patched_fm.is_empty()).then_some(patched_fm.as_str()),
                &norm_body,
            )
        } else {
            stitch_doc_save(parsed_disk.raw_frontmatter.as_deref(), &norm_body)
        }
    } else if let Some(patch) = properties {
        let parsed_disk = parse_note_content(rel_path, &disk_raw);
        let patched_fm = apply_frontmatter_patch(
            parsed_disk.raw_frontmatter.as_deref().unwrap_or(""),
            patch,
        )?;
        stitch_doc_save(
            (!patched_fm.is_empty()).then_some(patched_fm.as_str()),
            &parsed_disk.body_markdown,
        )
    } else {
        return Err(AppError::ParseError(
            "save_note requires bodyMarkdown, rawContent, or properties".to_string(),
        ));
    };

    ws.create_snapshot_if_needed(rel_path, &disk_raw, snapshot_reason)?;
    write_and_index_note(ws, rel_path, &abs_path, &new_content, false)
}

pub fn create_folder_impl(
    ws: &WorkspaceState,
    parent_rel_path: &str,
    folder_name: &str,
) -> Result<String, AppError> {
    let parent_rel = normalize_folder_rel(parent_rel_path)?;
    if !parent_rel.is_empty() {
        let parent_abs = resolve_safe_path(&ws.root, &parent_rel, true)?;
        if !parent_abs.is_dir() {
            return Err(AppError::InvalidPath(format!(
                "Parent folder path is not a directory: {parent_rel}"
            )));
        }
    }

    let trimmed = folder_name.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidPath(
            "Folder name cannot be empty".to_string(),
        ));
    }
    let (safe_name, _) = sanitize_filename_stem(trimmed);
    let rel_path = if parent_rel.is_empty() {
        safe_name
    } else {
        format!("{parent_rel}/{safe_name}")
    };
    let abs_path = resolve_safe_path(&ws.root, &rel_path, false)?;
    if std::fs::symlink_metadata(&abs_path).is_ok() {
        return Err(AppError::InvalidPath(format!(
            "Folder already exists: {rel_path}"
        )));
    }
    std::fs::create_dir_all(&abs_path)?;
    Ok(rel_path)
}

pub fn create_note_impl(
    ws: &WorkspaceState,
    folder_rel_path: &str,
    title: &str,
    template_rel_path: Option<&str>,
) -> Result<NoteDocument, AppError> {
    let folder_rel = normalize_folder_rel(folder_rel_path)?;
    if !folder_rel.is_empty() {
        let folder_abs = resolve_safe_path(&ws.root, &folder_rel, false)?;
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

    let (rel_path, abs_path, _) = resolve_unique_note_path(&ws.root, &folder_rel, &safe_stem)?;

    let content = if let Some(tpl_rel) = template_rel_path.map(str::trim).filter(|s| !s.is_empty())
    {
        ensure_note_rel_path(tpl_rel)?;
        let tpl_abs = resolve_safe_path(&ws.root, tpl_rel, true)?;
        let tpl_raw = read_note_raw(&tpl_abs)?;
        let today = Local::now().format("%Y-%m-%d").to_string();
        let expanded = tpl_raw
            .replace("{{title}}", &display_title)
            .replace("{{date}}", &today);
        if had_illegal {
            let parsed_tpl = parse_note_content(&rel_path, &expanded);
            let mut patch = serde_json::Map::new();
            patch.insert(
                "title".to_string(),
                serde_json::Value::String(display_title),
            );
            let patched_fm = apply_frontmatter_patch(
                parsed_tpl.raw_frontmatter.as_deref().unwrap_or(""),
                &patch,
            )?;
            stitch_doc_save(
                (!patched_fm.is_empty()).then_some(patched_fm.as_str()),
                &parsed_tpl.body_markdown,
            )
        } else {
            expanded
        }
    } else if had_illegal {
        let mut patch = serde_json::Map::new();
        patch.insert(
            "title".to_string(),
            serde_json::Value::String(display_title),
        );
        apply_frontmatter_patch("", &patch)?
    } else {
        String::new()
    };

    write_and_index_note(ws, &rel_path, &abs_path, &content, false)?;
    Ok(build_note_document(&rel_path, &abs_path, content))
}

fn split_and_sanitize_note_target(
    root: &Path,
    raw_target: &str,
) -> Result<(String, String, bool), AppError> {
    if raw_target.is_empty()
        || raw_target.starts_with('/')
        || raw_target.contains('\\')
        || raw_target.contains('\0')
    {
        return Err(AppError::InvalidPath(format!(
            "Invalid target path: {raw_target}"
        )));
    }

    let (dir_opt, leaf) = match raw_target.rsplit_once('/') {
        Some((dir, leaf)) => (Some(dir), leaf),
        None => (None, raw_target),
    };

    if leaf.is_empty() || leaf == "." || leaf == ".." {
        return Err(AppError::InvalidPath(format!(
            "Invalid target filename: {raw_target}"
        )));
    }

    if let Some(dir) = dir_opt {
        ensure_note_rel_path(dir)?;
        resolve_safe_path(root, dir, false)?;
    } else {
        let bytes = leaf.as_bytes();
        if bytes.len() >= 2
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && !leaf[2..].starts_with(' ')
        {
            return Err(AppError::InvalidPath(format!(
                "Drive prefix not allowed in relative path: {raw_target}"
            )));
        }
    }

    let display_stem = strip_md_suffix(leaf).trim();
    let (safe_stem, had_illegal) = sanitize_filename_stem(display_stem);
    let sanitized_rel = match dir_opt {
        Some(dir) if !dir.is_empty() => format!("{dir}/{safe_stem}.md"),
        _ => format!("{safe_stem}.md"),
    };
    ensure_note_rel_path(&sanitized_rel)?;
    Ok((sanitized_rel, display_stem.to_string(), had_illegal))
}

fn split_and_sanitize_folder_target(root: &Path, raw_target: &str) -> Result<String, AppError> {
    if raw_target.is_empty()
        || raw_target.starts_with('/')
        || raw_target.contains('\\')
        || raw_target.contains('\0')
    {
        return Err(AppError::InvalidPath(format!(
            "Invalid folder path: {raw_target}"
        )));
    }
    let trimmed = raw_target.trim_end_matches('/');
    let (parent_opt, leaf) = match trimmed.rsplit_once('/') {
        Some((p, l)) => (Some(p), l),
        None => (None, trimmed),
    };
    if leaf.is_empty() || leaf == "." || leaf == ".." {
        return Err(AppError::InvalidPath(format!(
            "Invalid folder name: {raw_target}"
        )));
    }
    if let Some(parent) = parent_opt {
        ensure_note_rel_path(parent)?;
        resolve_safe_path(root, parent, false)?;
    } else {
        let bytes = leaf.as_bytes();
        if bytes.len() >= 2
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && !leaf[2..].starts_with(' ')
        {
            return Err(AppError::InvalidPath(format!(
                "Drive prefix not allowed in folder path: {raw_target}"
            )));
        }
    }
    let (safe_leaf, _) = sanitize_filename_stem(leaf);
    let sanitized = match parent_opt {
        Some(p) if !p.is_empty() => format!("{p}/{safe_leaf}"),
        _ => safe_leaf,
    };
    ensure_note_rel_path(&sanitized)?;
    Ok(sanitized)
}

fn rewrite_wikilinks_across_workspace(
    ws: &WorkspaceState,
    old_stem: &str,
    old_rel: &str,
    new_target: &str,
) -> Result<usize, AppError> {
    let tree = scan_workspace_tree(&ws.root)?;
    let mut files = Vec::new();
    flatten_tree_files(&tree, &mut files);

    let mut total_updated = 0usize;
    for file_rel in files {
        let Ok(file_abs) = resolve_safe_path(&ws.root, &file_rel, true) else {
            continue;
        };
        let raw = match read_note_raw(&file_abs) {
            Ok(text) => text,
            Err(err) => {
                tracing::warn!(rel_path = %file_rel, error = %err, "Skipping file during wikilink rewrite");
                continue;
            }
        };
        if !raw.contains("[[") {
            continue;
        }
        let (rewritten, count) = rewrite_wikilinks_in_markdown(&raw, old_stem, old_rel, new_target);
        if count > 0 {
            write_and_index_note(ws, &file_rel, &file_abs, &rewritten, false)?;
            total_updated += count;
        }
    }
    Ok(total_updated)
}

fn sync_frontmatter_title_if_needed(
    raw_content: &str,
    rel_path: &str,
    display_title: &str,
    force_title: bool,
) -> Result<Option<String>, AppError> {
    let parsed = parse_note_content(rel_path, raw_content);
    let has_title_key = parsed.frontmatter.contains_key("title");
    let fm_title_differs = parsed
        .frontmatter
        .get("title")
        .and_then(|v| v.as_str())
        .map(str::trim)
        != Some(display_title);

    if !(force_title || has_title_key) || !fm_title_differs {
        return Ok(None);
    }

    let mut patch = serde_json::Map::new();
    patch.insert(
        "title".to_string(),
        serde_json::Value::String(display_title.to_string()),
    );
    let patched_fm =
        apply_frontmatter_patch(parsed.raw_frontmatter.as_deref().unwrap_or(""), &patch)?;
    Ok(Some(stitch_doc_save(
        (!patched_fm.is_empty()).then_some(patched_fm.as_str()),
        &parsed.body_markdown,
    )))
}

pub fn rename_note_impl(
    ws: &WorkspaceState,
    old_rel_path: &str,
    new_rel_path: &str,
) -> Result<RenameResult, AppError> {
    ensure_note_rel_path(old_rel_path)?;
    let old_abs = resolve_safe_path(&ws.root, old_rel_path, true)?;
    if old_abs.is_dir() {
        return Err(AppError::InvalidPath(format!(
            "Source path is a directory, not a note: {old_rel_path}"
        )));
    }

    let (sanitized_new_rel, display_title, had_illegal) =
        split_and_sanitize_note_target(&ws.root, new_rel_path)?;
    let new_abs = resolve_safe_path(&ws.root, &sanitized_new_rel, false)?;

    if old_rel_path == sanitized_new_rel {
        let current_content = read_note_raw(&old_abs)?;
        if let Some(updated_content) = sync_frontmatter_title_if_needed(
            &current_content,
            &sanitized_new_rel,
            &display_title,
            had_illegal,
        )? {
            write_and_index_note(ws, &sanitized_new_rel, &old_abs, &updated_content, false)?;
        }
        return Ok(RenameResult {
            new_rel_path: sanitized_new_rel,
            updated_links: 0,
        });
    }

    let pre_content = read_note_raw(&old_abs)?;
    let pre_hash = sha256_hex(&pre_content);
    ws.record_self_write(old_rel_path, None);
    ws.record_self_write(&sanitized_new_rel, Some(&pre_hash));

    if let Err(err) = atomic_rename_file(&old_abs, &new_abs) {
        ws.clear_self_write_if_matches(old_rel_path, None);
        ws.clear_self_write_if_matches(&sanitized_new_rel, Some(&pre_hash));
        return Err(err);
    }
    ws.record_self_write(old_rel_path, None);

    let mut final_content = read_note_raw(&new_abs)?;
    if let Some(updated_content) = sync_frontmatter_title_if_needed(
        &final_content,
        &sanitized_new_rel,
        &display_title,
        had_illegal,
    )? {
        final_content = updated_content;
        let updated_hash = sha256_hex(&final_content);
        ws.record_self_write(&sanitized_new_rel, Some(&updated_hash));
        atomic_write_lf(&new_abs, &final_content)?;
    }

    ws.db.delete_page_by_rel_path(old_rel_path)?;
    let final_hash = sha256_hex(&final_content);
    ws.record_self_write(&sanitized_new_rel, Some(&final_hash));
    index_note_content(
        ws,
        &sanitized_new_rel,
        &new_abs,
        &final_content,
        &final_hash,
        false,
    )?;

    let old_dir = old_rel_path
        .rsplit_once('/')
        .map(|(d, _)| d)
        .unwrap_or("");
    let new_dir = sanitized_new_rel
        .rsplit_once('/')
        .map(|(d, _)| d)
        .unwrap_or("");
    let new_target = if old_dir == new_dir {
        rel_stem(&sanitized_new_rel).to_string()
    } else {
        strip_md_suffix(&sanitized_new_rel).to_string()
    };

    let updated_links = rewrite_wikilinks_across_workspace(
        ws,
        rel_stem(old_rel_path),
        old_rel_path,
        &new_target,
    )?;

    Ok(RenameResult {
        new_rel_path: sanitized_new_rel,
        updated_links,
    })
}

pub fn rename_folder_impl(
    ws: &WorkspaceState,
    old_rel_path: &str,
    new_rel_path: &str,
) -> Result<RenameResult, AppError> {
    let old_clean = old_rel_path.trim_end_matches('/');
    ensure_note_rel_path(old_clean)?;
    let old_abs = resolve_safe_path(&ws.root, old_clean, true)?;
    if !old_abs.is_dir() {
        return Err(AppError::InvalidPath(format!(
            "Source path is not a directory: {old_rel_path}"
        )));
    }

    let sanitized_new_rel = split_and_sanitize_folder_target(&ws.root, new_rel_path)?;
    let new_abs = resolve_safe_path(&ws.root, &sanitized_new_rel, false)?;

    if old_clean == sanitized_new_rel {
        return Ok(RenameResult {
            new_rel_path: sanitized_new_rel,
            updated_links: 0,
        });
    }

    let prefix = format!("{old_clean}/");
    let tree = scan_workspace_tree(&ws.root)?;
    let mut all_files = Vec::new();
    flatten_tree_files(&tree, &mut all_files);
    let moved_files: Vec<(String, String)> = all_files
        .into_iter()
        .filter_map(|old_child| {
            let new_child = old_child
                .strip_prefix(&prefix)
                .map(|rest| format!("{sanitized_new_rel}/{rest}"))?;
            Some((old_child, new_child))
        })
        .collect();

    let moved_hashes: Vec<(String, String, Option<String>)> = moved_files
        .iter()
        .map(|(old_child_rel, new_child_rel)| {
            let hash = resolve_safe_path(&ws.root, old_child_rel, true)
                .ok()
                .and_then(|p| read_note_raw(&p).ok())
                .map(|raw| sha256_hex(&raw));
            ws.record_self_write(old_child_rel, None);
            if let Some(ref h) = hash {
                ws.record_self_write(new_child_rel, Some(h));
            }
            (old_child_rel.clone(), new_child_rel.clone(), hash)
        })
        .collect();

    if let Err(err) = atomic_rename_file(&old_abs, &new_abs) {
        for (old_child_rel, new_child_rel, hash) in &moved_hashes {
            ws.clear_self_write_if_matches(old_child_rel, None);
            if let Some(ref h) = hash {
                ws.clear_self_write_if_matches(new_child_rel, Some(h));
            }
        }
        return Err(err);
    }

    let mut updated_links = 0usize;
    for (old_child_rel, new_child_rel) in &moved_files {
        ws.record_self_write(old_child_rel, None);
        ws.db.delete_page_by_rel_path(old_child_rel)?;
        let new_child_abs = resolve_safe_path(&ws.root, new_child_rel, true)?;
        if let Ok(raw) = read_note_raw(&new_child_abs) {
            let hash = sha256_hex(&raw);
            ws.record_self_write(new_child_rel, Some(&hash));
            index_note_content(ws, new_child_rel, &new_child_abs, &raw, &hash, false)?;
        }
        updated_links += rewrite_wikilinks_across_workspace(
            ws,
            "",
            old_child_rel,
            strip_md_suffix(new_child_rel),
        )?;
    }

    Ok(RenameResult {
        new_rel_path: sanitized_new_rel,
        updated_links,
    })
}

fn snapshot_before_delete(
    ws: &WorkspaceState,
    rel_path: &str,
    abs_path: &Path,
) -> Result<(), AppError> {
    if is_ignored_path(&ws.root, rel_path)? {
        return Ok(());
    }
    match read_note_raw(abs_path) {
        Ok(content) => {
            ws.snapshots
                .create_snapshot(rel_path, &content, SnapshotReason::PreDelete)?;
        }
        Err(err @ (AppError::FileTooLarge { .. } | AppError::ParseError(_))) => {
            tracing::warn!(rel_path = %rel_path, error = %err, "Skipping pre-delete snapshot for unreadable/oversized note");
        }
        Err(err) => return Err(err),
    }
    Ok(())
}

pub fn delete_note_impl(ws: &WorkspaceState, rel_path: &str) -> Result<(), AppError> {
    ensure_note_rel_path(rel_path)?;
    let abs_path = resolve_safe_path(&ws.root, rel_path, true)?;
    if abs_path.is_dir() {
        return Err(AppError::InvalidPath(format!(
            "Path is a directory, not a note: {rel_path}"
        )));
    }
    snapshot_before_delete(ws, rel_path, &abs_path)?;
    ws.record_self_write(rel_path, None);
    if let Err(err) = trash_path(&abs_path) {
        ws.clear_self_write_if_matches(rel_path, None);
        return Err(err);
    }
    ws.record_self_write(rel_path, None);
    ws.db.delete_page_by_rel_path(rel_path)?;
    Ok(())
}

pub fn delete_folder_impl(ws: &WorkspaceState, rel_path: &str) -> Result<(), AppError> {
    let clean = rel_path.trim_end_matches('/');
    ensure_note_rel_path(clean)?;
    let abs_path = resolve_safe_path(&ws.root, clean, true)?;
    if !abs_path.is_dir() {
        return Err(AppError::InvalidPath(format!(
            "Path is not a directory: {rel_path}"
        )));
    }

    let prefix = format!("{clean}/");
    let tree = scan_workspace_tree(&ws.root)?;
    let mut all_files = Vec::new();
    flatten_tree_files(&tree, &mut all_files);
    let mut deleted_rels: Vec<String> = Vec::new();
    for child_rel in all_files.into_iter().filter(|p| p.starts_with(&prefix)) {
        if let Ok(child_abs) = resolve_safe_path(&ws.root, &child_rel, true) {
            snapshot_before_delete(ws, &child_rel, &child_abs)?;
        }
        deleted_rels.push(child_rel);
    }

    let indexed_paths: Vec<String> = ws
        .db
        .get_indexed_mtimes()?
        .into_keys()
        .filter(|p| p.starts_with(&prefix))
        .collect();

    let mut seen_deleted = std::collections::HashSet::new();
    let mut all_deleted = Vec::new();
    for p in deleted_rels.into_iter().chain(indexed_paths.iter().cloned()) {
        if seen_deleted.insert(p.clone()) {
            all_deleted.push(p);
        }
    }

    for p in &all_deleted {
        ws.record_self_write(p, None);
    }
    if let Err(err) = trash_path(&abs_path) {
        for p in &all_deleted {
            ws.clear_self_write_if_matches(p, None);
        }
        return Err(err);
    }
    for p in &all_deleted {
        ws.record_self_write(p, None);
    }
    for p in indexed_paths {
        ws.db.delete_page_by_rel_path(&p)?;
    }
    Ok(())
}

fn is_transient_windows_lock(err: &std::io::Error) -> bool {
    if matches!(
        err.kind(),
        std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::WouldBlock
    ) {
        return true;
    }
    matches!(err.raw_os_error(), Some(5 | 32 | 33))
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let parent = target.parent().ok_or_else(|| {
        AppError::InvalidPath(format!(
            "Asset target has no parent directory: {}",
            target.display()
        ))
    })?;
    std::fs::create_dir_all(parent)?;

    let seq = TEMP_ASSET_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!(".nyatat-asset-{}-{seq}.tmp", std::process::id()));
    {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(bytes)?;
        file.flush()?;
        file.sync_all()?;
    }

    for (attempt, delay_ms) in ASSET_RETRY_DELAYS_MS.iter().enumerate() {
        match std::fs::rename(&tmp_path, target) {
            Ok(()) => return Ok(()),
            Err(err) => {
                let is_last = attempt + 1 == ASSET_RETRY_DELAYS_MS.len();
                if is_last || !is_transient_windows_lock(&err) {
                    let _ = std::fs::remove_file(&tmp_path);
                    return Err(AppError::IoError(err.to_string()));
                }
                std::thread::sleep(std::time::Duration::from_millis(*delay_ms));
            }
        }
    }
    Ok(())
}

pub fn save_asset_impl(
    ws: &WorkspaceState,
    bytes: &[u8],
    ext: &str,
    note_rel_path: Option<&str>,
) -> Result<SaveAssetResult, AppError> {
    if bytes.len() > MAX_ASSET_BYTES {
        return Err(AppError::FileTooLarge {
            message: format!(
                "Asset size ({} bytes) exceeds {} byte limit",
                bytes.len(),
                MAX_ASSET_BYTES
            ),
            max_bytes: MAX_ASSET_BYTES,
        });
    }

    let clean_ext = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    if clean_ext.is_empty()
        || clean_ext.len() > 16
        || !clean_ext.chars().all(|c| c.is_ascii_alphanumeric())
    {
        return Err(AppError::InvalidPath(format!(
            "Invalid asset extension: {ext}"
        )));
    }

    let depth = match note_rel_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(rel) => {
            resolve_safe_path(&ws.root, rel, false)?;
            rel.trim_matches('/').matches('/').count()
        }
        None => 0,
    };

    let digest = Sha256::digest(bytes);
    let hex_hash = hex::encode(digest);
    let filename = format!("{}.{clean_ext}", &hex_hash[..16]);
    let asset_ws_rel = format!("assets/{filename}");

    let assets_dir_abs = resolve_safe_path(&ws.root, "assets", false)?;
    std::fs::create_dir_all(&assets_dir_abs)?;
    let canon_root = std::fs::canonicalize(&ws.root)?;
    let canon_assets = std::fs::canonicalize(&assets_dir_abs)?;
    if !canon_assets.starts_with(&canon_root) {
        return Err(AppError::SymlinkEscape(
            "assets directory escapes workspace root".to_string(),
        ));
    }

    let abs_target = resolve_safe_path(&ws.root, &asset_ws_rel, false)?;
    atomic_write_bytes(&abs_target, bytes)?;

    let rel_path = format!("{}{}", "../".repeat(depth), asset_ws_rel);
    let asset_url = crate::format_asset_url(&filename);
    Ok(SaveAssetResult {
        rel_path,
        asset_url,
    })
}

#[tauri::command]
pub async fn read_note(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    rel_path: String,
) -> Result<NoteDocument, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || read_note_impl(&ws, &rel_path)).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn save_note(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    rel_path: String,
    expected_hash: String,
    body_markdown: Option<String>,
    raw_content: Option<String>,
    properties: Option<serde_json::Map<String, serde_json::Value>>,
    snapshot_reason: Option<SnapshotReason>,
) -> Result<SaveNoteResult, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || {
        save_note_impl(
            &ws,
            &rel_path,
            &expected_hash,
            body_markdown.as_deref(),
            raw_content.as_deref(),
            properties.as_ref(),
            snapshot_reason,
        )
    })
    .await
}

#[tauri::command]
pub async fn create_folder(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    parent_rel_path: String,
    folder_name: String,
) -> Result<String, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || create_folder_impl(&ws, &parent_rel_path, &folder_name)).await
}

#[tauri::command]
pub async fn create_note(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    folder_rel_path: String,
    title: String,
    template_rel_path: Option<String>,
) -> Result<NoteDocument, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || {
        create_note_impl(&ws, &folder_rel_path, &title, template_rel_path.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn rename_note(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    old_rel_path: String,
    new_rel_path: String,
) -> Result<RenameResult, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || rename_note_impl(&ws, &old_rel_path, &new_rel_path)).await
}

#[tauri::command]
pub async fn rename_folder(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    old_rel_path: String,
    new_rel_path: String,
) -> Result<RenameResult, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || rename_folder_impl(&ws, &old_rel_path, &new_rel_path)).await
}

#[tauri::command]
pub async fn delete_note(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    rel_path: String,
) -> Result<(), AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || delete_note_impl(&ws, &rel_path)).await
}

#[tauri::command]
pub async fn delete_folder(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    rel_path: String,
) -> Result<(), AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || delete_folder_impl(&ws, &rel_path)).await
}

#[tauri::command]
pub async fn save_asset(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<SaveAssetResult, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    let ext = request
        .headers()
        .get("x-ext")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .ok_or_else(|| AppError::InvalidPath("Missing x-ext header".to_string()))?;
    let note_rel_path = request
        .headers()
        .get("x-note-rel-path")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let bytes = match request.body() {
        InvokeBody::Raw(raw) => raw.clone(),
        InvokeBody::Json(_) => {
            return Err(AppError::ParseError(
                "save_asset expects Raw IPC binary payload".to_string(),
            ));
        }
    };

    run_blocking(move || save_asset_impl(&ws, &bytes, &ext, note_rel_path.as_deref())).await
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    use nyatat_core::db::IndexDb;
    use nyatat_core::fs_ops::{atomic_write_lf, sha256_hex};
    use nyatat_core::parser::parse_note_content;

    use super::*;
    use crate::state::{canonical_workspace_root, WorkspaceState};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TestVault {
        root: PathBuf,
        ws: WorkspaceState,
    }

    impl TestVault {
        fn new() -> Self {
            let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let base = std::env::temp_dir().join(format!(
                "nyatat-tauri-test-{}-{}",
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
            Self { root: base, ws }
        }
    }

    impl Drop for TestVault {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn test_save_note_doc_mode_stitches_raw_frontmatter() {
        let vault = TestVault::new();
        let initial = "---\n# Keep this comment byte-identical\ncustom_agent_id: 42\naliases:\n  - alpha\nstatus: To Do\n---\nOld body\n";
        let abs = vault.ws.root.join("Notes/Agent.md");
        let hash = atomic_write_lf(&abs, initial).unwrap();
        let parsed = parse_note_content("Notes/Agent.md", initial);
        vault
            .ws
            .db
            .upsert_page(
                "Notes/Agent.md",
                1000,
                initial.len() as i64,
                &hash,
                &parsed,
                false,
            )
            .unwrap();

        let saved = save_note_impl(
            &vault.ws,
            "Notes/Agent.md",
            &hash,
            Some("Updated body from Doc mode\n"),
            None,
            None,
            None,
        )
        .unwrap();

        let on_disk = std::fs::read_to_string(&abs).unwrap();
        assert_eq!(
            on_disk,
            "---\n# Keep this comment byte-identical\ncustom_agent_id: 42\naliases:\n  - alpha\nstatus: To Do\n---\nUpdated body from Doc mode\n"
        );
        assert_eq!(saved.content_hash, sha256_hex(&on_disk));
    }

    #[test]
    fn test_save_note_plain_file_never_injects_frontmatter() {
        let vault = TestVault::new();
        let initial = "# Plain Note\nFirst paragraph\n";
        let abs = vault.ws.root.join("Plain.md");
        let hash = atomic_write_lf(&abs, initial).unwrap();

        save_note_impl(
            &vault.ws,
            "Plain.md",
            &hash,
            Some("# Plain Note\nUpdated paragraph\n"),
            None,
            None,
            None,
        )
        .unwrap();

        let on_disk = std::fs::read_to_string(&abs).unwrap();
        assert_eq!(on_disk, "# Plain Note\nUpdated paragraph\n");
        assert!(!on_disk.contains("---"));
    }

    #[test]
    fn test_save_note_conflict_detected() {
        let vault = TestVault::new();
        let initial = "# Title\nDisk version\n";
        let abs = vault.ws.root.join("Conflict.md");
        let disk_hash = atomic_write_lf(&abs, initial).unwrap();

        let err = save_note_impl(
            &vault.ws,
            "Conflict.md",
            "stale-hash-0000",
            Some("# Title\nClient stale edit\n"),
            None,
            None,
            None,
        )
        .unwrap_err();

        match err {
            AppError::ConflictDetected {
                disk_hash: actual_hash,
                disk_content,
                ..
            } => {
                assert_eq!(actual_hash, disk_hash);
                assert_eq!(disk_content, initial);
            }
            other => panic!("Expected ConflictDetected, got {other:?}"),
        }
    }

    #[test]
    fn test_rename_note_rewrites_wikilinks() {
        let vault = TestVault::new();
        let a_content = "# Note A\nContent A\n";
        let b_content = "See [[A|Alias#Bab1]] and [[A#Intro]] and `[[A]]`.\n";
        let a_hash = atomic_write_lf(&vault.ws.root.join("A.md"), a_content).unwrap();
        let b_hash = atomic_write_lf(&vault.ws.root.join("B.md"), b_content).unwrap();

        vault
            .ws
            .db
            .upsert_page(
                "A.md",
                1000,
                a_content.len() as i64,
                &a_hash,
                &parse_note_content("A.md", a_content),
                false,
            )
            .unwrap();
        vault
            .ws
            .db
            .upsert_page(
                "B.md",
                1000,
                b_content.len() as i64,
                &b_hash,
                &parse_note_content("B.md", b_content),
                false,
            )
            .unwrap();

        let res = rename_note_impl(&vault.ws, "A.md", "A-Baru.md").unwrap();
        assert_eq!(res.new_rel_path, "A-Baru.md");
        assert_eq!(res.updated_links, 2);

        assert!(!vault.ws.root.join("A.md").exists());
        assert!(vault.ws.root.join("A-Baru.md").exists());
        let b_after = std::fs::read_to_string(vault.ws.root.join("B.md")).unwrap();
        assert_eq!(
            b_after,
            "See [[A-Baru|Alias#Bab1]] and [[A-Baru#Intro]] and `[[A]]`.\n"
        );
    }

    #[test]
    fn test_create_note_sanitizes_and_resolves_collisions() {
        let vault = TestVault::new();
        let first = create_note_impl(&vault.ws, "Meetings", "Meeting: Review Q4?", None).unwrap();
        assert_eq!(first.rel_path, "Meetings/Meeting - Review Q4.md");
        assert_eq!(first.title, "Meeting: Review Q4?");
        assert!(first.has_frontmatter);

        let clean = create_note_impl(&vault.ws, "Notes", "Judul", None).unwrap();
        assert_eq!(clean.rel_path, "Notes/Judul.md");
        assert!(!clean.has_frontmatter);

        let collided = create_note_impl(&vault.ws, "Notes", "Judul", None).unwrap();
        assert_eq!(collided.rel_path, "Notes/Judul-2.md");
    }

    #[test]
    fn test_save_asset_dynamic_rel_path_and_50mb_cap() {
        let vault = TestVault::new();
        let png_bytes = b"\x89PNG\r\n\x1a\nfake-png-data";

        let root_asset = save_asset_impl(&vault.ws, png_bytes, ".PNG", Some("Root.md")).unwrap();
        assert!(root_asset.rel_path.starts_with("assets/"));
        assert!(!root_asset.rel_path.starts_with("../"));
        assert!(root_asset.rel_path.ends_with(".png"));

        let nested_asset =
            save_asset_impl(&vault.ws, png_bytes, "png", Some("Work/Q4/Plan.md")).unwrap();
        assert!(nested_asset.rel_path.starts_with("../../assets/"));

        let too_big = vec![0u8; MAX_ASSET_BYTES + 1];
        let err = save_asset_impl(&vault.ws, &too_big, "bin", None).unwrap_err();
        assert!(matches!(
            err,
            AppError::FileTooLarge {
                max_bytes: MAX_ASSET_BYTES,
                ..
            }
        ));
    }

    #[test]
    fn test_rename_folder_updates_index_and_qualified_wikilinks() {
        let vault = TestVault::new();
        let note = "# Sub\nBody\n";
        let ref_note = "Link [[OldDir/Sub]] and [[Sub]].\n";
        atomic_write_lf(&vault.ws.root.join("OldDir/Sub.md"), note).unwrap();
        atomic_write_lf(&vault.ws.root.join("Ref.md"), ref_note).unwrap();

        let res = rename_folder_impl(&vault.ws, "OldDir", "NewDir").unwrap();
        assert_eq!(res.new_rel_path, "NewDir");
        assert_eq!(res.updated_links, 1);
        assert!(vault.ws.root.join("NewDir/Sub.md").exists());
        assert_eq!(
            std::fs::read_to_string(vault.ws.root.join("Ref.md")).unwrap(),
            "Link [[NewDir/Sub]] and [[Sub]].\n"
        );
    }

    #[test]
    fn test_crlf_bom_read_save_and_illegal_rename_fallback() {
        let vault = TestVault::new();
        let raw_bytes = b"\xEF\xBB\xBF# BOM Note\r\nLine 1\r\n";
        let abs = vault.ws.root.join("BomNote.md");
        std::fs::write(&abs, raw_bytes).unwrap();

        let doc = read_note_impl(&vault.ws, "BomNote.md").unwrap();
        assert_eq!(doc.raw_content, "# BOM Note\nLine 1\n");

        // Saving back with the hash from read_note_impl must succeed without false ConflictDetected
        let saved = save_note_impl(
            &vault.ws,
            "BomNote.md",
            &doc.content_hash,
            None,
            Some("# BOM Note\r\nLine 1\r\nLine 2\r\n"),
            None,
            None,
        )
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(&abs).unwrap(),
            "# BOM Note\nLine 1\nLine 2\n"
        );
        assert_ne!(saved.content_hash, doc.content_hash);

        // Renaming to a Windows-illegal title writes title fallback; drive prefix still rejected
        let renamed = rename_note_impl(&vault.ws, "BomNote.md", "Q: Review?.md").unwrap();
        assert_eq!(renamed.new_rel_path, "Q - Review.md");
        let after = read_note_impl(&vault.ws, "Q - Review.md").unwrap();
        assert_eq!(after.title, "Q: Review?");

        assert!(matches!(
            rename_note_impl(&vault.ws, "Q - Review.md", "C:evil.md"),
            Err(AppError::InvalidPath(_))
        ));
    }

    #[test]
    fn test_rename_note_updates_existing_frontmatter_title_without_polluting_plain_notes() {
        let vault = TestVault::new();

        // 1. Note with frontmatter `title: Old` must update `title: New` on rename
        let with_title = "---\ntitle: Old\nstatus: To Do\n---\nBody content\n";
        atomic_write_lf(&vault.ws.root.join("Notes/Old.md"), with_title).unwrap();
        let res = rename_note_impl(&vault.ws, "Notes/Old.md", "Notes/New.md").unwrap();
        assert_eq!(res.new_rel_path, "Notes/New.md");
        let doc = read_note_impl(&vault.ws, "Notes/New.md").unwrap();
        assert_eq!(doc.title, "New");
        assert_eq!(
            doc.frontmatter.get("title").and_then(|v| v.as_str()),
            Some("New")
        );
        assert_eq!(
            doc.frontmatter.get("status").and_then(|v| v.as_str()),
            Some("To Do")
        );

        // 2. Same-path rename still syncs mismatched frontmatter `title`
        atomic_write_lf(
            &vault.ws.root.join("Notes/Same.md"),
            "---\ntitle: Stale Title\n---\nBody\n",
        )
        .unwrap();
        rename_note_impl(&vault.ws, "Notes/Same.md", "Notes/Same.md").unwrap();
        let same_doc = read_note_impl(&vault.ws, "Notes/Same.md").unwrap();
        assert_eq!(same_doc.title, "Same");
        assert_eq!(
            same_doc.frontmatter.get("title").and_then(|v| v.as_str()),
            Some("Same")
        );

        // 3. Note with frontmatter lacking `title` must NOT have `title:` injected
        atomic_write_lf(
            &vault.ws.root.join("Notes/TaskA.md"),
            "---\nstatus: To Do\n---\nBody\n",
        )
        .unwrap();
        rename_note_impl(&vault.ws, "Notes/TaskA.md", "Notes/TaskB.md").unwrap();
        let task_doc = read_note_impl(&vault.ws, "Notes/TaskB.md").unwrap();
        assert_eq!(task_doc.title, "TaskB");
        assert!(!task_doc.frontmatter.contains_key("title"));

        // 4. Plain markdown note must remain frontmatter-free
        atomic_write_lf(&vault.ws.root.join("PlainA.md"), "# Plain\nText\n").unwrap();
        rename_note_impl(&vault.ws, "PlainA.md", "PlainB.md").unwrap();
        let plain_doc = read_note_impl(&vault.ws, "PlainB.md").unwrap();
        assert!(!plain_doc.has_frontmatter);
        assert!(!plain_doc.raw_content.contains("---"));
    }
}
