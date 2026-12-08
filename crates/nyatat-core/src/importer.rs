use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

use crate::db::IndexDb;
use crate::error::AppError;
use crate::fs_ops::{
    atomic_write_bytes, atomic_write_lf, canonicalize_root, normalize_lf_and_strip_bom,
    resolve_safe_path, sanitize_filename_stem, sha256_bytes_hex,
};
use crate::models::ImportSummary;
use crate::parser::{
    parse_note_content, split_frontmatter, strip_md_suffix_ci, FenceTracker, non_code_ranges,
};

/// Maximum uncompressed size allowed for `.md` and `.csv` entries (10 MB).
pub const MAX_TEXT_ENTRY_BYTES: usize = 10 * 1024 * 1024;
/// Maximum uncompressed size allowed for binary media asset entries (50 MB).
pub const MAX_ASSET_ENTRY_BYTES: usize = 50 * 1024 * 1024;
/// Maximum total uncompressed bytes allowed across an entire archive (500 MB).
pub const MAX_TOTAL_EXTRACTED_BYTES: usize = 500 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EntryKind {
    Markdown,
    Csv,
    Asset,
}

struct PendingCsv {
    archive_segments: Vec<String>,
    raw_bytes: Vec<u8>,
}

struct PendingPage {
    archive_segments: Vec<String>,
    rel_path: String,
    content: String,
}

struct ArchiveIndex {
    assets: HashMap<String, String>,
    notes: HashMap<String, String>,
}

impl ArchiveIndex {
    fn new() -> Self {
        Self {
            assets: HashMap::new(),
            notes: HashMap::new(),
        }
    }

    fn insert_lookup_keys(map: &mut HashMap<String, String>, segments: &[String], value: &str) {
        let exact = segments.join("/");
        let lower = exact.to_ascii_lowercase();
        let stripped = strip_uuids_in_archive_path(segments).join("/");
        let stripped_lower = stripped.to_ascii_lowercase();

        for key in [exact, lower, stripped, stripped_lower] {
            if !key.is_empty() {
                map.entry(key).or_insert_with(|| value.to_string());
            }
        }
    }

    fn lookup(map: &HashMap<String, String>, archive_path: &str) -> Option<String> {
        if let Some(hit) = map.get(archive_path) {
            return Some(hit.clone());
        }
        let lower = archive_path.to_ascii_lowercase();
        if let Some(hit) = map.get(&lower) {
            return Some(hit.clone());
        }
        let segments: Vec<String> = archive_path.split('/').map(str::to_string).collect();
        let stripped = strip_uuids_in_archive_path(&segments).join("/");
        map.get(&stripped)
            .or_else(|| map.get(&stripped.to_ascii_lowercase()))
            .cloned()
    }
}

struct PathAllocator {
    used_rel_paths_lower: HashSet<String>,
}

impl PathAllocator {
    fn new() -> Self {
        Self {
            used_rel_paths_lower: HashSet::new(),
        }
    }

    fn allocate_unique_md(
        &mut self,
        workspace_root: &Path,
        folder_segments: &[String],
        clean_stem: &str,
    ) -> Result<(String, String), AppError> {
        let base_stem = if clean_stem.trim().is_empty() {
            "Untitled"
        } else {
            clean_stem.trim()
        };

        let mut suffix = 1usize;
        loop {
            let candidate_stem = if suffix == 1 {
                base_stem.to_string()
            } else {
                format!("{base_stem}-{suffix}")
            };
            let rel_path = join_segments_with_file(folder_segments, &format!("{candidate_stem}.md"));
            let rel_lower = rel_path.to_ascii_lowercase();
            let abs_path = resolve_safe_path(workspace_root, &rel_path, false)?;

            if !self.used_rel_paths_lower.contains(&rel_lower)
                && std::fs::symlink_metadata(&abs_path).is_err()
            {
                self.used_rel_paths_lower.insert(rel_lower);
                return Ok((rel_path, candidate_stem));
            }
            suffix += 1;
        }
    }
}

/// Strips a trailing ` <32-hex-chars>` Notion export UUID suffix from a folder or file stem.
pub fn strip_notion_uuid_suffix(stem: &str) -> String {
    let bytes = stem.as_bytes();
    if bytes.len() >= 33
        && bytes[bytes.len() - 33] == b' '
        && bytes[bytes.len() - 32..].iter().all(u8::is_ascii_hexdigit)
    {
        stem[..bytes.len() - 33].to_string()
    } else {
        stem.to_string()
    }
}

fn strip_uuids_in_archive_path(segments: &[String]) -> Vec<String> {
    let len = segments.len();
    segments
        .iter()
        .enumerate()
        .map(|(idx, seg)| {
            if idx + 1 == len {
                let (stem, ext) = split_filename_stem_ext(seg);
                let clean_stem = strip_notion_uuid_suffix(stem);
                match ext {
                    Some(e) => format!("{clean_stem}.{e}"),
                    None => clean_stem,
                }
            } else {
                strip_notion_uuid_suffix(seg)
            }
        })
        .collect()
}

fn split_filename_stem_ext(file_name: &str) -> (&str, Option<&str>) {
    match file_name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() => (stem, Some(ext)),
        _ => (file_name, None),
    }
}

fn has_drive_prefix(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn join_segments(segments: &[String]) -> String {
    segments.join("/")
}

fn join_segments_with_file(folder_segments: &[String], file_name: &str) -> String {
    if folder_segments.is_empty() {
        file_name.to_string()
    } else {
        format!("{}/{file_name}", folder_segments.join("/"))
    }
}

fn sanitize_folder_segment(raw_segment: &str) -> String {
    let without_uuid = strip_notion_uuid_suffix(raw_segment);
    let (mut clean, _) = sanitize_filename_stem(&without_uuid);
    while clean.starts_with('.') {
        clean.remove(0);
    }
    if clean.is_empty() {
        clean = "Folder".to_string();
    }
    if matches!(clean.to_ascii_lowercase().as_str(), ".git" | ".nyatat" | "assets") {
        clean.push('_');
    }
    clean
}

fn clean_folder_segments(target_prefix: &[String], dir_segments: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(target_prefix.len() + dir_segments.len());
    out.extend(target_prefix.iter().cloned());
    for seg in dir_segments {
        out.push(sanitize_folder_segment(seg));
    }
    out
}

fn normalize_target_folder(
    workspace_root: &Path,
    target_folder: &str,
) -> Result<Vec<String>, AppError> {
    let trimmed = target_folder.trim().trim_matches('/');
    if trimmed.is_empty() || trimmed == "." {
        return Ok(Vec::new());
    }
    resolve_safe_path(workspace_root, trimmed, false)?;
    let mut out = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(AppError::InvalidPath(format!(
                "Invalid target folder segment in: {target_folder}"
            )));
        }
        if seg.starts_with('.') || seg.eq_ignore_ascii_case("assets") {
            return Err(AppError::IgnoredPath(format!(
                "Target folder cannot use reserved directory: {target_folder}"
            )));
        }
        let (clean, _) = sanitize_filename_stem(seg);
        out.push(clean);
    }
    Ok(out)
}

fn validate_archive_entry_path(
    entry: &zip::read::ZipFile<'_, File>,
) -> Result<Option<Vec<String>>, String> {
    let raw_name = entry.name();
    if raw_name.is_empty()
        || raw_name.contains('\0')
        || raw_name.starts_with('/')
        || raw_name.starts_with('\\')
        || has_drive_prefix(raw_name)
        || entry.enclosed_name().is_none()
    {
        return Err(format!("Skipped unsafe zip entry path: '{raw_name}'"));
    }

    if entry
        .unix_mode()
        .is_some_and(|mode| (mode & 0o170000) == 0o120000)
    {
        return Err(format!("Skipped symlink archive entry: '{raw_name}'"));
    }

    let mut segments = Vec::new();
    for seg in raw_name.split(['/', '\\']) {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || has_drive_prefix(seg) {
            return Err(format!("Skipped zip-slip entry path: '{raw_name}'"));
        }
        segments.push(seg.to_string());
    }

    if entry.is_dir() || raw_name.ends_with('/') || raw_name.ends_with('\\') || segments.is_empty()
    {
        return Ok(None);
    }

    if segments.first().is_some_and(|s| s == "__MACOSX")
        || segments.last().is_some_and(|s| s == ".DS_Store")
    {
        return Ok(None);
    }

    Ok(Some(segments))
}

fn classify_entry(file_name: &str) -> EntryKind {
    match split_filename_stem_ext(file_name).1 {
        Some(ext) if ext.eq_ignore_ascii_case("md") => EntryKind::Markdown,
        Some(ext) if ext.eq_ignore_ascii_case("csv") => EntryKind::Csv,
        _ => EntryKind::Asset,
    }
}

fn read_bounded_entry(
    entry: &mut zip::read::ZipFile<'_, File>,
    cap: usize,
    total_extracted: &mut usize,
) -> Result<Option<Vec<u8>>, AppError> {
    let remaining_total = MAX_TOTAL_EXTRACTED_BYTES.saturating_sub(*total_extracted);
    let read_limit = cap.min(remaining_total);
    let prealloc = usize::try_from(entry.size().min(1024 * 1024)).unwrap_or(1024 * 1024);

    let mut buf = Vec::with_capacity(prealloc);
    entry
        .by_ref()
        .take((read_limit as u64).saturating_add(1))
        .read_to_end(&mut buf)?;

    if buf.len() > cap {
        let next_total = total_extracted.saturating_add(buf.len());
        if next_total > MAX_TOTAL_EXTRACTED_BYTES {
            return Err(AppError::FileTooLarge {
                message: format!(
                    "Archive extraction exceeded {MAX_TOTAL_EXTRACTED_BYTES} byte total cap"
                ),
                max_bytes: MAX_TOTAL_EXTRACTED_BYTES,
            });
        }
        *total_extracted = next_total;
        return Ok(None);
    }

    let next_total = total_extracted.saturating_add(buf.len());
    if next_total > MAX_TOTAL_EXTRACTED_BYTES {
        return Err(AppError::FileTooLarge {
            message: format!(
                "Archive extraction exceeded {MAX_TOTAL_EXTRACTED_BYTES} byte total cap"
            ),
            max_bytes: MAX_TOTAL_EXTRACTED_BYTES,
        });
    }

    *total_extracted = next_total;
    Ok(Some(buf))
}

fn sanitize_asset_extension(file_name: &str) -> Option<String> {
    let ext = split_filename_stem_ext(file_name).1?;
    let clean: String = ext
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    (!clean.is_empty()).then_some(clean)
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

fn write_and_index_imported_note(
    workspace_root: &Path,
    rel_path: &str,
    content: &str,
    db: &IndexDb,
    summary: &mut ImportSummary,
) -> Result<(), AppError> {
    let abs_path = resolve_safe_path(workspace_root, rel_path, false)?;
    let content_hash = atomic_write_lf(&abs_path, content)?;
    let (mtime_ms, file_size) = file_meta_ms_size(&abs_path)?;
    let normalized = normalize_lf_and_strip_bom(content.as_bytes())?;
    let parsed = parse_note_content(rel_path, &normalized);
    db.upsert_page(rel_path, mtime_ms, file_size, &content_hash, &parsed, true)?;
    summary.imported_pages += 1;
    Ok(())
}

fn normalize_csv_key(raw_header: &str) -> String {
    let trimmed = raw_header.trim().to_ascii_lowercase();
    match trimmed.as_str() {
        "status" => "status".to_string(),
        "due" | "due_date" | "due date" => "due_date".to_string(),
        "priority" => "priority".to_string(),
        "tags" | "tag" => "tags".to_string(),
        "reminder" | "reminder_at" | "reminder date" => "reminder_at".to_string(),
        "created" | "created_at" | "created time" => "created_at".to_string(),
        "updated" | "updated_at" | "last edited time" => "updated_at".to_string(),
        _ => {
            let mut key = String::with_capacity(trimmed.len());
            let mut prev_underscore = false;
            for ch in trimmed.chars() {
                if ch.is_ascii_alphanumeric() {
                    key.push(ch);
                    prev_underscore = false;
                } else if !prev_underscore && !key.is_empty() {
                    key.push('_');
                    prev_underscore = true;
                }
            }
            let cleaned = key.trim_end_matches('_').to_string();
            if cleaned == "id" {
                "notion_id".to_string()
            } else {
                cleaned
            }
        }
    }
}

fn pick_csv_title_column(headers: &csv::StringRecord) -> usize {
    if let Some(idx) = headers
        .iter()
        .position(|h| h.trim().eq_ignore_ascii_case("name"))
    {
        return idx;
    }
    if let Some(idx) = headers
        .iter()
        .position(|h| h.trim().eq_ignore_ascii_case("title"))
    {
        return idx;
    }
    0
}

fn build_csv_row_markdown(
    headers: &csv::StringRecord,
    record: &csv::StringRecord,
    title_col_idx: usize,
    row_title: &str,
) -> Result<String, AppError> {
    let mut mapping = serde_yaml_ng::Mapping::new();
    mapping.insert(
        serde_yaml_ng::Value::String("title".to_string()),
        serde_yaml_ng::Value::String(row_title.to_string()),
    );

    for (idx, raw_header) in headers.iter().enumerate() {
        if idx == title_col_idx {
            continue;
        }
        let Some(raw_val) = record.get(idx) else {
            continue;
        };
        let val = raw_val.trim();
        if val.is_empty() {
            continue;
        }
        let key = normalize_csv_key(raw_header);
        if key.is_empty() || key == "title" {
            continue;
        }
        let yaml_key = serde_yaml_ng::Value::String(key.clone());
        if key == "tags" {
            let items: Vec<serde_yaml_ng::Value> = val
                .split(',')
                .map(|part| part.trim().trim_start_matches('#').trim())
                .filter(|part| !part.is_empty())
                .map(|part| serde_yaml_ng::Value::String(part.to_string()))
                .collect();
            if !items.is_empty() {
                mapping.insert(yaml_key, serde_yaml_ng::Value::Sequence(items));
            }
        } else {
            mapping.insert(yaml_key, serde_yaml_ng::Value::String(val.to_string()));
        }
    }

    let serialized = serde_yaml_ng::to_string(&serde_yaml_ng::Value::Mapping(mapping))
        .map_err(|e| AppError::ParseError(format!("Failed to serialize CSV row YAML: {e}")))?;
    let body = serialized.strip_prefix("---\n").unwrap_or(&serialized);
    if body.ends_with('\n') {
        Ok(format!("---\n{body}---\n"))
    } else {
        Ok(format!("---\n{body}\n---\n"))
    }
}

fn import_csv_database(
    csv_entry: &PendingCsv,
    workspace_root: &Path,
    target_prefix: &[String],
    allocator: &mut PathAllocator,
    archive_index: &mut ArchiveIndex,
    db: &IndexDb,
    summary: &mut ImportSummary,
) -> Result<(), AppError> {
    let archive_path = join_segments(&csv_entry.archive_segments);
    let text = match normalize_lf_and_strip_bom(&csv_entry.raw_bytes) {
        Ok(t) => t,
        Err(err) => {
            summary
                .warnings
                .push(format!("Skipped CSV '{archive_path}': {err}"));
            return Ok(());
        }
    };

    let (dir_segs, file_name) = match csv_entry.archive_segments.split_last() {
        Some((file, dirs)) => (dirs, file.as_str()),
        None => return Ok(()),
    };
    let raw_stem = split_filename_stem_ext(file_name).0;
    let db_folder_name = sanitize_folder_segment(raw_stem);
    let mut db_folder_segments = clean_folder_segments(target_prefix, dir_segs);
    db_folder_segments.push(db_folder_name.clone());

    let db_folder_rel = join_segments(&db_folder_segments);
    let db_folder_abs = resolve_safe_path(workspace_root, &db_folder_rel, false)?;
    std::fs::create_dir_all(&db_folder_abs)?;
    summary.imported_databases += 1;

    ArchiveIndex::insert_lookup_keys(
        &mut archive_index.notes,
        &csv_entry.archive_segments,
        &db_folder_name,
    );

    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .from_reader(text.as_bytes());
    let headers = match reader.headers() {
        Ok(h) => h.clone(),
        Err(err) => {
            summary.warnings.push(format!(
                "Failed to parse CSV headers for '{archive_path}': {err}"
            ));
            return Ok(());
        }
    };
    if headers.is_empty() {
        return Ok(());
    }

    let title_col_idx = pick_csv_title_column(&headers);
    for (row_idx, result) in reader.records().enumerate() {
        let record = match result {
            Ok(rec) => rec,
            Err(err) => {
                summary.warnings.push(format!(
                    "Skipped malformed CSV row {} in '{archive_path}': {err}",
                    row_idx + 1
                ));
                continue;
            }
        };
        if record.iter().all(|cell| cell.trim().is_empty()) {
            continue;
        }
        let raw_title = record
            .get(title_col_idx)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Untitled");
        let (clean_stem, _) = sanitize_filename_stem(raw_title);
        let (row_rel_path, _) =
            allocator.allocate_unique_md(workspace_root, &db_folder_segments, &clean_stem)?;
        let note_content = build_csv_row_markdown(&headers, &record, title_col_idx, raw_title)?;
        write_and_index_imported_note(workspace_root, &row_rel_path, &note_content, db, summary)?;
    }

    Ok(())
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn resolve_archive_relative_path(source_dir: &[String], decoded_rel: &str) -> Option<String> {
    let normalized = decoded_rel.replace('\\', "/");
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return None;
    }

    let mut stack: Vec<String> = if trimmed.starts_with('/') {
        Vec::new()
    } else {
        source_dir.to_vec()
    };

    for seg in trimmed.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop()?;
            }
            other => stack.push(other.to_string()),
        }
    }

    (!stack.is_empty()).then(|| stack.join("/"))
}

fn is_external_or_anchor(dest: &str) -> bool {
    if dest.is_empty() || dest.starts_with('#') || dest.starts_with("//") {
        return true;
    }
    if let Some(colon_idx) = dest.find(':') {
        let scheme = &dest[..colon_idx];
        let after_colon = &dest[colon_idx + 1..];
        let valid_scheme = !scheme.is_empty()
            && scheme.as_bytes()[0].is_ascii_alphabetic()
            && scheme
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'));
        if valid_scheme {
            if after_colon.starts_with("//") {
                return true;
            }
            let lower = scheme.to_ascii_lowercase();
            if matches!(
                lower.as_str(),
                "mailto" | "tel" | "sms" | "data" | "javascript" | "vbscript" | "about" | "blob"
            ) {
                return true;
            }
        }
    }
    false
}

fn split_dest_and_title(raw: &str) -> (&str, Option<&str>) {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix('<') {
        if let Some(end_angle) = rest.find('>') {
            let dest = rest[..end_angle].trim();
            let title = rest[end_angle + 1..].trim();
            return (dest, (!title.is_empty()).then_some(title));
        }
    }
    for (idx, ch) in trimmed.char_indices() {
        if ch.is_whitespace() {
            let after = trimmed[idx..].trim_start();
            if (after.starts_with('"') && after.ends_with('"') && after.len() >= 2)
                || (after.starts_with('\'') && after.ends_with('\'') && after.len() >= 2)
            {
                return (trimmed[..idx].trim_end(), Some(after));
            }
        }
    }
    (trimmed, None)
}

fn is_escaped_at(bytes: &[u8], idx: usize) -> bool {
    let mut slash_count = 0usize;
    let mut pos = idx;
    while pos > 0 && bytes[pos - 1] == b'\\' {
        slash_count += 1;
        pos -= 1;
    }
    slash_count % 2 == 1
}

fn find_matching_bracket(bytes: &[u8], open_idx: usize) -> Option<usize> {
    let mut i = open_idx + 1;
    let mut depth = 1usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 2,
            b'\n' | b'\r' => return None,
            b'[' => {
                depth += 1;
                i += 1;
            }
            b']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
                i += 1;
            }
            _ => i += 1,
        }
    }
    None
}

fn find_matching_paren(bytes: &[u8], open_idx: usize) -> Option<usize> {
    let mut i = open_idx + 1;
    let mut depth = 1usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 2,
            b'\n' | b'\r' => return None,
            b'(' => {
                depth += 1;
                i += 1;
            }
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
                i += 1;
            }
            _ => i += 1,
        }
    }
    None
}

fn format_wikilink(target_stem: &str, heading: Option<&str>, label: &str) -> String {
    let label_clean = label.trim();
    let label_no_uuid = strip_notion_uuid_suffix(label_clean);
    let label_no_ext = strip_md_suffix_ci(label_no_uuid.trim());
    let differs_meaningfully = !label_clean.is_empty()
        && !label_clean.eq_ignore_ascii_case(target_stem)
        && !label_no_uuid.trim().eq_ignore_ascii_case(target_stem)
        && !label_no_ext.eq_ignore_ascii_case(target_stem);

    let heading_clean = heading.map(|h| percent_decode(h).trim().to_string());
    let mut out = String::from("[[");
    out.push_str(target_stem);
    if let Some(h) = heading_clean.as_deref().filter(|s| !s.is_empty()) {
        out.push('#');
        out.push_str(h);
    }
    if differs_meaningfully {
        out.push('|');
        out.push_str(label_clean);
    }
    out.push_str("]]");
    out
}

fn try_rewrite_link(
    is_image: bool,
    label: &str,
    raw_dest: &str,
    source_archive_dir: &[String],
    note_dir_depth: usize,
    archive_index: &ArchiveIndex,
) -> Option<String> {
    let (dest_url, title_opt) = split_dest_and_title(raw_dest);
    if is_external_or_anchor(dest_url) {
        return None;
    }

    let (path_part, fragment_opt) = match dest_url.split_once('#') {
        Some((p, f)) => (p, Some(f)),
        None => (dest_url, None),
    };
    if path_part.trim().is_empty() {
        return None;
    }

    let decoded_path = percent_decode(path_part);
    let resolved_archive_path = resolve_archive_relative_path(source_archive_dir, &decoded_path)?;

    if let Some(asset_rel) = ArchiveIndex::lookup(&archive_index.assets, &resolved_archive_path) {
        let prefix = "../".repeat(note_dir_depth);
        let rel_link = format!("{prefix}{asset_rel}");
        let bang = if is_image { "!" } else { "" };
        return Some(match title_opt {
            Some(title) => format!("{bang}[{label}]({rel_link} {title})"),
            None => format!("{bang}[{label}]({rel_link})"),
        });
    }

    if is_image {
        return None;
    }

    if let Some(target_stem) = ArchiveIndex::lookup(&archive_index.notes, &resolved_archive_path) {
        return Some(format_wikilink(&target_stem, fragment_opt, label));
    }

    let file_name = resolved_archive_path
        .rsplit_once('/')
        .map(|(_, f)| f)
        .unwrap_or(&resolved_archive_path);
    let (stem, ext) = split_filename_stem_ext(file_name);
    if ext.is_some_and(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("csv")) {
        let no_uuid = strip_notion_uuid_suffix(stem);
        let (clean_stem, _) = sanitize_filename_stem(&no_uuid);
        return Some(format_wikilink(&clean_stem, fragment_opt, label));
    }

    None
}

fn rewrite_md_links_in_line(
    line: &str,
    source_archive_dir: &[String],
    note_dir_depth: usize,
    archive_index: &ArchiveIndex,
) -> (String, usize) {
    let ranges = non_code_ranges(line);
    let mut out = String::with_capacity(line.len());
    let mut last_copied = 0usize;
    let mut count = 0usize;

    for (start, end) in ranges {
        out.push_str(&line[last_copied..start]);
        let slice = &line[start..end];
        let bytes = slice.as_bytes();
        let mut cursor = 0usize;

        while cursor < bytes.len() {
            let Some(rel_open) = slice[cursor..].find('[') else {
                break;
            };
            let bracket_open = cursor + rel_open;

            // Preserve `[[Wiki-links]]` untouched.
            if bytes.get(bracket_open + 1) == Some(&b'[')
                || (bracket_open > 0 && bytes[bracket_open - 1] == b'[')
            {
                out.push_str(&slice[cursor..bracket_open + 1]);
                cursor = bracket_open + 1;
                continue;
            }

            let is_image = bracket_open > 0 && bytes[bracket_open - 1] == b'!';
            let link_start = if is_image {
                bracket_open - 1
            } else {
                bracket_open
            };

            if is_escaped_at(bytes, link_start) {
                out.push_str(&slice[cursor..bracket_open + 1]);
                cursor = bracket_open + 1;
                continue;
            }

            let Some(bracket_close) = find_matching_bracket(bytes, bracket_open) else {
                out.push_str(&slice[cursor..bracket_open + 1]);
                cursor = bracket_open + 1;
                continue;
            };

            if bytes.get(bracket_close + 1) != Some(&b'(') {
                out.push_str(&slice[cursor..bracket_open + 1]);
                cursor = bracket_open + 1;
                continue;
            }

            let Some(paren_close) = find_matching_paren(bytes, bracket_close + 1) else {
                out.push_str(&slice[cursor..bracket_open + 1]);
                cursor = bracket_open + 1;
                continue;
            };

            let label = &slice[bracket_open + 1..bracket_close];
            let raw_dest = &slice[bracket_close + 2..paren_close];
            if let Some(replacement) = try_rewrite_link(
                is_image,
                label,
                raw_dest,
                source_archive_dir,
                note_dir_depth,
                archive_index,
            ) {
                out.push_str(&slice[cursor..link_start]);
                out.push_str(&replacement);
                count += 1;
                cursor = paren_close + 1;
            } else {
                out.push_str(&slice[cursor..paren_close + 1]);
                cursor = paren_close + 1;
            }
        }

        out.push_str(&slice[cursor..]);
        last_copied = end;
    }

    out.push_str(&line[last_copied..]);
    (out, count)
}

fn rewrite_markdown_links(
    normalized_lf: &str,
    source_archive_dir: &[String],
    note_rel_path: &str,
    archive_index: &ArchiveIndex,
) -> (String, usize) {
    let split = split_frontmatter(normalized_lf);
    let note_dir_depth = note_rel_path.matches('/').count();
    let mut fence = FenceTracker::default();
    let mut total_rewrites = 0usize;
    let mut out_lines = Vec::new();

    for (idx, line) in normalized_lf.split('\n').enumerate() {
        if idx < split.body_start_line {
            out_lines.push(line.to_string());
            continue;
        }
        let in_fence = fence.process_line(line);
        if in_fence {
            out_lines.push(line.to_string());
        } else {
            let (rewritten, count) =
                rewrite_md_links_in_line(line, source_archive_dir, note_dir_depth, archive_index);
            total_rewrites += count;
            out_lines.push(rewritten);
        }
    }

    (out_lines.join("\n"), total_rewrites)
}

/// Imports a Notion `.zip` export into `workspace_root/target_folder` and indexes notes into `db`.
pub fn import_notion_zip(
    zip_path: &Path,
    workspace_root: &Path,
    target_folder: &str,
    db: &IndexDb,
) -> Result<ImportSummary, AppError> {
    let canon_root = canonicalize_root(workspace_root)?;
    let target_prefix = normalize_target_folder(&canon_root, target_folder)?;

    let zip_file = File::open(zip_path).map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            AppError::NotFound(format!("Notion ZIP archive not found: {}", zip_path.display()))
        } else {
            AppError::IoError(err.to_string())
        }
    })?;
    let mut archive = zip::ZipArchive::new(zip_file)
        .map_err(|err| AppError::ParseError(format!("Invalid Notion ZIP archive: {err}")))?;

    let mut summary = ImportSummary {
        imported_pages: 0,
        imported_databases: 0,
        imported_assets: 0,
        rewritten_links: 0,
        warnings: Vec::new(),
    };
    let mut archive_index = ArchiveIndex::new();
    let mut written_assets = HashSet::new();
    let mut pending_csvs = Vec::new();
    let mut raw_pages: Vec<(Vec<String>, String)> = Vec::new();
    let mut total_extracted = 0usize;

    // Pass 1: Validate every zip entry, enforce bounded streaming reads, and store binary assets.
    for idx in 0..archive.len() {
        let mut entry = archive
            .by_index(idx)
            .map_err(|err| AppError::ParseError(format!("Corrupt ZIP entry #{idx}: {err}")))?;

        let segments = match validate_archive_entry_path(&entry) {
            Ok(Some(segs)) => segs,
            Ok(None) => continue,
            Err(warning) => {
                summary.warnings.push(warning);
                continue;
            }
        };

        let archive_path = join_segments(&segments);
        let file_name = segments.last().map(String::as_str).unwrap_or("");
        let kind = classify_entry(file_name);
        let cap = match kind {
            EntryKind::Markdown | EntryKind::Csv => MAX_TEXT_ENTRY_BYTES,
            EntryKind::Asset => MAX_ASSET_ENTRY_BYTES,
        };

        let Some(bytes) = read_bounded_entry(&mut entry, cap, &mut total_extracted)? else {
            summary.warnings.push(format!(
                "Skipped oversized entry '{archive_path}': exceeds {cap} byte limit"
            ));
            continue;
        };

        match kind {
            EntryKind::Asset => {
                let hash16 = &sha256_bytes_hex(&bytes)[..16];
                let asset_name = match sanitize_asset_extension(file_name) {
                    Some(ext) => format!("{hash16}.{ext}"),
                    None => hash16.to_string(),
                };
                let asset_rel = format!("assets/{asset_name}");
                let dest_abs = resolve_safe_path(&canon_root, &asset_rel, false)?;
                if written_assets.insert(asset_rel.clone()) {
                    atomic_write_bytes(&dest_abs, &bytes)?;
                    summary.imported_assets += 1;
                }
                ArchiveIndex::insert_lookup_keys(&mut archive_index.assets, &segments, &asset_rel);
            }
            EntryKind::Csv => {
                pending_csvs.push(PendingCsv {
                    archive_segments: segments,
                    raw_bytes: bytes,
                });
            }
            EntryKind::Markdown => match normalize_lf_and_strip_bom(&bytes) {
                Ok(text) => raw_pages.push((segments, text)),
                Err(err) => summary
                    .warnings
                    .push(format!("Skipped Markdown '{archive_path}': {err}")),
            },
        }
    }

    let mut allocator = PathAllocator::new();

    // Pass 2a: Import CSV databases into folders of frontmatter-backed Markdown notes.
    for csv_entry in &pending_csvs {
        import_csv_database(
            csv_entry,
            &canon_root,
            &target_prefix,
            &mut allocator,
            &mut archive_index,
            db,
            &mut summary,
        )?;
    }

    // Pass 2b: Allocate collision-safe workspace paths for all Markdown pages before rewriting links.
    let mut pending_pages = Vec::with_capacity(raw_pages.len());
    for (segments, content) in raw_pages {
        let Some((file_name, dir_segs)) = segments.split_last() else {
            continue;
        };
        let raw_stem = split_filename_stem_ext(file_name).0;
        let no_uuid = strip_notion_uuid_suffix(raw_stem);
        let (clean_stem, _) = sanitize_filename_stem(&no_uuid);
        let folder_segs = clean_folder_segments(&target_prefix, dir_segs);

        let (rel_path, final_stem) =
            allocator.allocate_unique_md(&canon_root, &folder_segs, &clean_stem)?;
        ArchiveIndex::insert_lookup_keys(&mut archive_index.notes, &segments, &final_stem);

        pending_pages.push(PendingPage {
            archive_segments: segments,
            rel_path,
            content,
        });
    }

    // Pass 3: Rewrite relative links/assets, write atomically, and index into SQLite.
    for page in pending_pages {
        let source_dir = &page.archive_segments[..page.archive_segments.len().saturating_sub(1)];
        let (rewritten, count) =
            rewrite_markdown_links(&page.content, source_dir, &page.rel_path, &archive_index);
        summary.rewritten_links += count;
        write_and_index_imported_note(&canon_root, &page.rel_path, &rewritten, db, &mut summary)?;
    }

    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, File};
    use std::io::Write;
    use tempfile::tempdir;
    use zip::write::SimpleFileOptions;
    use zip::CompressionMethod;

    use crate::fs_ops::sha256_hex;
    use crate::models::Priority;
    use crate::parser::parse_note_content;

    fn sha256_bytes_hex16(bytes: &[u8]) -> String {
        sha256_bytes_hex(bytes)[..16].to_string()
    }

    fn write_test_zip(zip_path: &Path, entries: &[(&str, &[u8])]) {
        let file = File::create(zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (name, content) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(content).unwrap();
        }
        writer.finish().unwrap();
    }

    #[test]
    fn test_notion_zip_import_strips_uuids_converts_csv_and_rewrites_links() {
        let dir = tempdir().unwrap();
        let workspace = dir.path().join("vault");
        fs::create_dir_all(&workspace).unwrap();
        let db_path = workspace.join(".nyatat/index.db");
        let (db, _) = IndexDb::open_or_recover(&db_path).unwrap();

        let shot_bytes = b"\x89PNG\r\n\x1a\nshot-image-data";
        let diagram_bytes = b"\x89PNG\r\n\x1a\ndiagram-image-data";
        let shot_hash16 = sha256_bytes_hex16(shot_bytes);
        let diagram_hash16 = sha256_bytes_hex16(diagram_bytes);

        let overview_md = concat!(
            "# Project Overview\n\n",
            "Track work in [Tasks](Tasks%20abcdef1234567890abcdef1234567890.csv) ",
            "or [All Deliverables](Tasks%20abcdef1234567890abcdef1234567890.csv).\n",
            "See [Meeting Notes](Subfolder%2011112222333344445555666677778888/Meeting%20Notes%2099998888777766665555444433332222.md#Action%20Items).\n",
            "Inline code must stay literal: `[Tasks](Tasks%20abcdef1234567890abcdef1234567890.csv)`.\n\n",
            "![shot](shot%2000112233445566778899aabbccddeeff.png)\n"
        );
        let meeting_md = concat!(
            "# Meeting Notes\n\n",
            "Back to [Project Overview](../Project%20Overview%201234567890abcdef1234567890abcdef.md).\n",
            "![nested](Sub/diagram%20AABBCCDDEEFF00112233445566778899.png)\n"
        );
        let tasks_csv = "\u{FEFF}Name,Status,Due,Priority,Tags\r\nShip v1,To Do,2026-12-20,High,\"release, launch\"\r\nWrite: Docs?,Done,2026-12-25,Low,docs\r\n";

        let zip_path = dir.path().join("notion-export.zip");
        write_test_zip(
            &zip_path,
            &[
                (
                    "Project Overview 1234567890abcdef1234567890abcdef.md",
                    overview_md.as_bytes(),
                ),
                (
                    "Subfolder 11112222333344445555666677778888/Meeting Notes 99998888777766665555444433332222.md",
                    meeting_md.as_bytes(),
                ),
                (
                    "Tasks abcdef1234567890abcdef1234567890.csv",
                    tasks_csv.as_bytes(),
                ),
                (
                    "shot 00112233445566778899aabbccddeeff.png",
                    shot_bytes,
                ),
                (
                    "Subfolder 11112222333344445555666677778888/Sub/diagram AABBCCDDEEFF00112233445566778899.png",
                    diagram_bytes,
                ),
            ],
        );

        let summary = import_notion_zip(&zip_path, &workspace, "Notion", &db).unwrap();
        assert_eq!(summary.imported_databases, 1);
        assert_eq!(summary.imported_assets, 2);
        assert_eq!(summary.imported_pages, 4);
        assert_eq!(summary.rewritten_links, 6);
        assert!(summary.warnings.is_empty(), "warnings: {:?}", summary.warnings);

        let overview_out = fs::read_to_string(workspace.join("Notion/Project Overview.md")).unwrap();
        assert!(overview_out.contains("[[Tasks]]"), "got: {overview_out}");
        assert!(
            overview_out.contains("[[Tasks|All Deliverables]]"),
            "got: {overview_out}"
        );
        assert!(
            overview_out.contains("[[Meeting Notes#Action Items]]"),
            "got: {overview_out}"
        );
        assert!(
            overview_out.contains("`[Tasks](Tasks%20abcdef1234567890abcdef1234567890.csv)`"),
            "code span altered: {overview_out}"
        );
        assert!(
            overview_out.contains(&format!("![shot](../assets/{shot_hash16}.png)")),
            "got: {overview_out}"
        );

        let meeting_out =
            fs::read_to_string(workspace.join("Notion/Subfolder/Meeting Notes.md")).unwrap();
        assert!(meeting_out.contains("[[Project Overview]]"), "got: {meeting_out}");
        assert!(
            meeting_out.contains(&format!("![nested](../../assets/{diagram_hash16}.png)")),
            "got: {meeting_out}"
        );

        assert_eq!(
            fs::read(workspace.join(format!("assets/{shot_hash16}.png"))).unwrap(),
            shot_bytes
        );
        assert_eq!(
            fs::read(workspace.join(format!("assets/{diagram_hash16}.png"))).unwrap(),
            diagram_bytes
        );

        let ship_md = fs::read_to_string(workspace.join("Notion/Tasks/Ship v1.md")).unwrap();
        let ship_parsed = parse_note_content("Notion/Tasks/Ship v1.md", &ship_md);
        assert!(ship_parsed.has_frontmatter);
        assert_eq!(ship_parsed.title, "Ship v1");
        assert_eq!(
            ship_parsed.frontmatter.get("status").and_then(|v| v.as_str()),
            Some("To Do")
        );
        assert_eq!(
            ship_parsed.frontmatter.get("due_date").and_then(|v| v.as_str()),
            Some("2026-12-20")
        );
        assert_eq!(
            ship_parsed.frontmatter.get("priority").and_then(|v| v.as_str()),
            Some("High")
        );
        assert_eq!(
            ship_parsed.frontmatter.get("tags"),
            Some(&serde_json::json!(["release", "launch"]))
        );

        let docs_md = fs::read_to_string(workspace.join("Notion/Tasks/Write - Docs.md")).unwrap();
        let docs_parsed = parse_note_content("Notion/Tasks/Write - Docs.md", &docs_md);
        assert_eq!(docs_parsed.title, "Write: Docs?");

        let hits = db.search_notes("Ship", None, None, 10).unwrap();
        assert!(hits.iter().any(|h| h.rel_path == "Notion/Tasks/Ship v1.md"));

        let tasks = db.list_all_tasks().unwrap();
        let ship_task = tasks
            .iter()
            .find(|t| t.rel_path == "Notion/Tasks/Ship v1.md")
            .expect("Ship v1 indexed as task");
        assert_eq!(ship_task.status, "To Do");
        assert_eq!(ship_task.due_date.as_deref(), Some("2026-12-20"));
        assert_eq!(ship_task.priority, Some(Priority::High));
        assert_eq!(ship_task.tags, vec!["release", "launch"]);

        let overview_id = sha256_hex("Notion/Project Overview.md");
        let backlinks = db.get_backlinks(&overview_id).unwrap();
        assert!(backlinks
            .iter()
            .any(|b| b.source_rel_path == "Notion/Subfolder/Meeting Notes.md"));

        // Verify depth-0 root import emits `assets/<hash16>.<ext>` without `../`
        let root_ws = dir.path().join("root_vault");
        fs::create_dir_all(&root_ws).unwrap();
        let (root_db, _) = IndexDb::open_or_recover(&root_ws.join(".nyatat/index.db")).unwrap();
        let root_summary = import_notion_zip(&zip_path, &root_ws, "", &root_db).unwrap();
        assert_eq!(root_summary.imported_pages, 4);
        let root_overview = fs::read_to_string(root_ws.join("Project Overview.md")).unwrap();
        assert!(
            root_overview.contains(&format!("![shot](assets/{shot_hash16}.png)")),
            "expected root-relative asset link, got: {root_overview}"
        );
    }

    #[test]
    fn test_notion_zip_rejects_zip_slip_and_oversized_entries() {
        let dir = tempdir().unwrap();
        let workspace = dir.path().join("vault");
        fs::create_dir_all(&workspace).unwrap();
        let db_path = workspace.join(".nyatat/index.db");
        let (db, _) = IndexDb::open_or_recover(&db_path).unwrap();

        let oversized_md = vec![b'a'; 10 * 1024 * 1024 + 1024];
        let oversized_asset = vec![0u8; 50 * 1024 * 1024 + 1024];
        let zip_path = dir.path().join("malicious.zip");
        write_test_zip(
            &zip_path,
            &[
                ("../../evil.md", b"# Evil traversal"),
                ("/abs_evil.md", b"# Evil absolute"),
                ("C:\\win_evil.md", b"# Evil drive prefix"),
                (
                    "huge 1234567890abcdef1234567890abcdef.md",
                    &oversized_md,
                ),
                (
                    "huge_img 1234567890abcdef1234567890abcdef.png",
                    &oversized_asset,
                ),
                (
                    "good 1234567890abcdef1234567890abcdef.md",
                    b"# Safe Note\nValid content.\n",
                ),
            ],
        );

        let summary = import_notion_zip(&zip_path, &workspace, "Imports", &db).unwrap();
        assert!(!dir.path().join("evil.md").exists());
        assert!(!workspace.join("evil.md").exists());
        assert!(!workspace.join("abs_evil.md").exists());
        assert!(!workspace.join("win_evil.md").exists());
        assert!(!workspace.join("Imports/huge.md").exists());
        assert!(!workspace.join("assets").exists());
        assert!(workspace.join("Imports/good.md").exists());
        assert_eq!(summary.imported_pages, 1);
        assert_eq!(summary.imported_assets, 0);
        assert!(
            summary.warnings.len() >= 5,
            "expected warnings for 3 zip-slip entries + 2 oversized entries, got: {:?}",
            summary.warnings
        );
    }

    #[test]
    fn test_strip_uuid_collisions_code_fences_and_attachment_links() {
        assert_eq!(
            strip_notion_uuid_suffix("Sprint Plan 0123456789abcdef0123456789abcdef"),
            "Sprint Plan"
        );
        assert_eq!(
            strip_notion_uuid_suffix("Sprint Plan 0123456789ABCDEF0123456789ABCDEF"),
            "Sprint Plan"
        );
        assert_eq!(
            strip_notion_uuid_suffix("0123456789abcdef0123456789abcdef"),
            "0123456789abcdef0123456789abcdef"
        );
        assert_eq!(
            strip_notion_uuid_suffix("Short 012345"),
            "Short 012345"
        );

        let dir = tempdir().unwrap();
        let workspace = dir.path().join("vault");
        fs::create_dir_all(&workspace).unwrap();
        let (db, _) = IndexDb::open_or_recover(&workspace.join(".nyatat/index.db")).unwrap();

        let pdf_bytes = b"%PDF-1.4\nspec";
        let pdf_hash16 = sha256_bytes_hex16(pdf_bytes);
        let note_md = concat!(
            "---\n",
            "source: \"[Ignore](Other%2011111111111111111111111111111111.md)\"\n",
            "---\n",
            "Read [Spec](Spec%2022222222222222222222222222222222.pdf) and [External](https://example.com/a.md).\n",
            "Also see [Meeting: Notes](Meeting%3A%20Notes%2033333333333333333333333333333333.md).\n",
            "```markdown\n",
            "[Tasks](Tasks.csv)\n",
            "```\n"
        );
        let zip_path = dir.path().join("edge.zip");
        write_test_zip(
            &zip_path,
            &[
                ("Alpha 11111111111111111111111111111111.md", note_md.as_bytes()),
                ("Alpha 22222222222222222222222222222222.md", b"# Duplicate"),
                ("Meeting: Notes 33333333333333333333333333333333.md", b"# Meeting"),
                ("Spec 22222222222222222222222222222222.pdf", pdf_bytes),
            ],
        );

        let summary = import_notion_zip(&zip_path, &workspace, "Docs", &db).unwrap();
        assert_eq!(summary.imported_pages, 3);
        assert_eq!(summary.imported_assets, 1);
        assert_eq!(summary.rewritten_links, 2);

        assert!(workspace.join("Docs/Alpha.md").exists());
        assert!(workspace.join("Docs/Alpha-2.md").exists());
        assert!(workspace.join("Docs/Meeting - Notes.md").exists());

        let alpha = fs::read_to_string(workspace.join("Docs/Alpha.md")).unwrap();
        assert!(alpha.contains("source: \"[Ignore](Other%2011111111111111111111111111111111.md)\""));
        assert!(alpha.contains(&format!("[Spec](../assets/{pdf_hash16}.pdf)")));
        assert!(alpha.contains("[External](https://example.com/a.md)"));
        assert!(alpha.contains("[[Meeting - Notes|Meeting: Notes]]"));
        assert!(alpha.contains("```markdown\n[Tasks](Tasks.csv)\n```"));
    }
}
