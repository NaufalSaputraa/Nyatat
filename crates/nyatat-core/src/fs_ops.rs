use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{ErrorKind, Write};
use std::path::{Component, Path, PathBuf};

use ignore::gitignore::GitignoreBuilder;
use ignore::WalkBuilder;
use sha2::{Digest, Sha256};
use ulid::Ulid;

use crate::error::AppError;
use crate::models::FileTreeNode;

/// Maximum `.md` note size allowed (10 MB).
pub const MAX_NOTE_BYTES: usize = 10 * 1024 * 1024;

const RETRY_DELAYS_MS: [u64; 5] = [20, 30, 40, 50, 50];

/// Strips a leading UTF-8 BOM (if present) and normalizes CRLF (`\r\n`) to LF (`\n`).
pub fn normalize_lf_and_strip_bom(raw: &[u8]) -> Result<String, AppError> {
    let text = std::str::from_utf8(raw)
        .map_err(|e| AppError::ParseError(format!("Invalid UTF-8 content: {e}")))?;
    let stripped = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    Ok(stripped.replace("\r\n", "\n"))
}

/// Computes lowercase hex SHA-256 of raw bytes.
pub fn sha256_bytes_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

/// Computes lowercase hex SHA-256 of UTF-8 content.
pub fn sha256_hex(content: &str) -> String {
    sha256_bytes_hex(content.as_bytes())
}

/// Reads a note file up to `MAX_NOTE_BYTES`, returning normalized LF content without BOM.
pub fn read_note_raw(abs_path: &Path) -> Result<String, AppError> {
    let meta = match std::fs::metadata(abs_path) {
        Ok(m) => m,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Err(AppError::NotFound(format!(
                "Note not found: {}",
                abs_path.display()
            )));
        }
        Err(e) => return Err(AppError::IoError(e.to_string())),
    };
    if meta.len() > MAX_NOTE_BYTES as u64 {
        return Err(AppError::FileTooLarge {
            message: format!(
                "File {} ({} bytes) exceeds {} byte limit",
                abs_path.display(),
                meta.len(),
                MAX_NOTE_BYTES
            ),
            max_bytes: MAX_NOTE_BYTES,
        });
    }
    let bytes = std::fs::read(abs_path)?;
    normalize_lf_and_strip_bom(&bytes)
}

pub(crate) fn ensure_within_root(canon_root: &Path, canon_target: &Path) -> Result<(), AppError> {
    if !canon_target.starts_with(canon_root) {
        return Err(AppError::SymlinkEscape(format!(
            "Path {} escapes workspace root {}",
            canon_target.display(),
            canon_root.display()
        )));
    }
    Ok(())
}

pub(crate) fn canonicalize_root(root: &Path) -> Result<PathBuf, AppError> {
    dunce::canonicalize(root).map_err(|e| {
        if e.kind() == ErrorKind::NotFound {
            AppError::NotFound(format!("Workspace root not found: {}", root.display()))
        } else {
            AppError::IoError(e.to_string())
        }
    })
}

pub(crate) fn validate_rel_path(rel_path: &str) -> Result<Vec<OsString>, AppError> {
    if rel_path.is_empty()
        || rel_path.starts_with('/')
        || rel_path.contains('\\')
        || rel_path.contains('\0')
    {
        return Err(AppError::InvalidPath(format!(
            "Invalid relative path: {rel_path}"
        )));
    }
    let bytes = rel_path.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(AppError::InvalidPath(format!(
            "Drive prefix not allowed in relative path: {rel_path}"
        )));
    }

    let mut clean_parts = Vec::new();
    for comp in Path::new(rel_path).components() {
        match comp {
            Component::Normal(seg) => clean_parts.push(seg.to_os_string()),
            Component::CurDir => {
                return Err(AppError::InvalidPath(format!(
                    "Current-dir '.' segment not allowed: {rel_path}"
                )));
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(AppError::InvalidPath(format!(
                    "Path traversal or absolute path not allowed: {rel_path}"
                )));
            }
        }
    }
    if clean_parts.is_empty() {
        return Err(AppError::InvalidPath(format!(
            "Empty relative path: {rel_path}"
        )));
    }
    Ok(clean_parts)
}

/// Resolves a relative POSIX path inside `root`, blocking traversal and symlink escapes.
pub fn resolve_safe_path(
    root: &Path,
    rel_path: &str,
    must_exist: bool,
) -> Result<PathBuf, AppError> {
    let clean_parts = validate_rel_path(rel_path)?;
    let canon_root = canonicalize_root(root)?;

    let mut candidate = canon_root.clone();
    for part in &clean_parts {
        candidate.push(part);
    }

    if must_exist {
        match dunce::canonicalize(&candidate) {
            Ok(canon_target) => {
                ensure_within_root(&canon_root, &canon_target)?;
                return Ok(canon_target);
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {
                // Still verify existing ancestors (and dangling symlinks) do not escape root.
                check_existing_ancestors_within_root(&canon_root, &candidate)?;
                return Err(AppError::NotFound(format!(
                    "Path not found: {rel_path}"
                )));
            }
            Err(e) => return Err(AppError::IoError(e.to_string())),
        }
    }

    if let Ok(meta) = std::fs::symlink_metadata(&candidate) {
        return match dunce::canonicalize(&candidate) {
            Ok(canon_target) => {
                ensure_within_root(&canon_root, &canon_target)?;
                if meta.file_type().is_symlink() {
                    Ok(canon_target)
                } else if let (Some(canon_parent), Some(requested_leaf)) =
                    (canon_target.parent(), clean_parts.last())
                {
                    Ok(canon_parent.join(requested_leaf))
                } else {
                    Ok(canon_target)
                }
            }
            Err(_) => Err(AppError::SymlinkEscape(format!(
                "Dangling or unresolvable symlink at: {rel_path}"
            ))),
        };
    }

    let (canon_ancestor, suffix) = check_existing_ancestors_within_root(&canon_root, &candidate)?;
    let mut resolved = canon_ancestor;
    for part in suffix.into_iter().rev() {
        resolved.push(part);
    }
    Ok(resolved)
}

fn check_existing_ancestors_within_root(
    canon_root: &Path,
    candidate: &Path,
) -> Result<(PathBuf, Vec<std::ffi::OsString>), AppError> {
    let mut cur = candidate.to_path_buf();
    let mut suffix = Vec::new();

    loop {
        if std::fs::symlink_metadata(&cur).is_ok() {
            let canon_ancestor = dunce::canonicalize(&cur).map_err(|_| {
                AppError::SymlinkEscape(format!(
                    "Unresolvable symlink ancestor: {}",
                    cur.display()
                ))
            })?;
            ensure_within_root(canon_root, &canon_ancestor)?;
            return Ok((canon_ancestor, suffix));
        }

        if cur == canon_root {
            return Ok((canon_root.to_path_buf(), suffix));
        }

        match (cur.file_name().map(|n| n.to_os_string()), cur.parent()) {
            (Some(name), Some(parent)) => {
                suffix.push(name);
                cur = parent.to_path_buf();
            }
            _ => {
                return Err(AppError::SymlinkEscape(format!(
                    "Path escaped workspace root: {}",
                    candidate.display()
                )));
            }
        }
    }
}

fn is_windows_illegal_char(c: char) -> bool {
    matches!(c, ':' | '?' | '/' | '\\' | '*' | '"' | '<' | '>' | '|') || c.is_control()
}

fn is_windows_reserved_stem(stem: &str) -> bool {
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Sanitizes a note/folder title into a Windows-safe filename stem and reports whether it changed.
pub fn sanitize_filename_stem(title: &str) -> (String, bool) {
    let trimmed = title.trim();
    let has_illegal = trimmed.chars().any(is_windows_illegal_char);
    let ends_with_dot = trimmed.ends_with('.');
    let dot_only = !trimmed.is_empty() && trimmed.chars().all(|c| c == '.');
    let reserved = is_windows_reserved_stem(trimmed);

    if trimmed.is_empty() || dot_only {
        return ("Untitled".to_string(), true);
    }

    if !has_illegal && !ends_with_dot && !reserved {
        return (trimmed.to_string(), false);
    }

    let mut replaced = String::with_capacity(trimmed.len() + 8);
    for ch in trimmed.chars() {
        if is_windows_illegal_char(ch) {
            replaced.push_str(" - ");
        } else {
            replaced.push(ch);
        }
    }

    let mut tokens: Vec<&str> = Vec::new();
    for tok in replaced.split_whitespace() {
        if tok == "-" && tokens.last().copied() == Some("-") {
            continue;
        }
        tokens.push(tok);
    }
    while tokens.first().copied() == Some("-") {
        tokens.remove(0);
    }
    while tokens.last().copied() == Some("-") {
        tokens.pop();
    }

    let mut stem = tokens.join(" ");
    stem = stem.trim_end_matches('.').trim().to_string();
    if stem.is_empty() || stem.chars().all(|c| c == '.') {
        return ("Untitled".to_string(), true);
    }
    if is_windows_reserved_stem(&stem) {
        stem.push('_');
    }

    let modified = stem != trimmed || has_illegal || ends_with_dot || reserved;
    (stem, modified)
}

fn is_transient_windows_lock(err: &std::io::Error) -> bool {
    if matches!(err.kind(), ErrorKind::PermissionDenied | ErrorKind::WouldBlock) {
        return true;
    }
    matches!(err.raw_os_error(), Some(5 | 32 | 33))
}

pub(crate) fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let parent = target.parent().ok_or_else(|| {
        AppError::InvalidPath(format!(
            "Target path has no parent directory: {}",
            target.display()
        ))
    })?;
    std::fs::create_dir_all(parent)?;

    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(bytes)?;
    temp.as_file().flush()?;
    temp.as_file().sync_all()?;

    let mut pending = temp;
    for (attempt, delay_ms) in RETRY_DELAYS_MS.iter().enumerate() {
        match pending.persist(target) {
            Ok(_) => return Ok(()),
            Err(err) => {
                let is_last = attempt + 1 == RETRY_DELAYS_MS.len();
                if is_last || !is_transient_windows_lock(&err.error) {
                    return Err(AppError::IoError(err.error.to_string()));
                }
                pending = err.file;
                std::thread::sleep(std::time::Duration::from_millis(*delay_ms));
            }
        }
    }

    Ok(())
}

/// Atomically writes LF-normalized content without BOM to `target` and returns its SHA-256 hex digest.
pub fn atomic_write_lf(target: &Path, content: &str) -> Result<String, AppError> {
    let normalized = normalize_lf_and_strip_bom(content.as_bytes())?;
    let hash = sha256_hex(&normalized);
    atomic_write_bytes(target, normalized.as_bytes())?;
    Ok(hash)
}

fn rename_with_retry(from: &Path, to: &Path) -> Result<(), AppError> {
    for (attempt, delay_ms) in RETRY_DELAYS_MS.iter().enumerate() {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(err) => {
                let is_last = attempt + 1 == RETRY_DELAYS_MS.len();
                if is_last || !is_transient_windows_lock(&err) {
                    return Err(AppError::IoError(err.to_string()));
                }
                std::thread::sleep(std::time::Duration::from_millis(*delay_ms));
            }
        }
    }
    Ok(())
}

/// Atomically renames a file, supporting Windows case-only renames while rejecting collisions.
pub fn atomic_rename_file(old_abs: &Path, new_abs: &Path) -> Result<(), AppError> {
    if std::fs::symlink_metadata(old_abs).is_err() {
        return Err(AppError::NotFound(format!(
            "Source path not found: {}",
            old_abs.display()
        )));
    }
    if old_abs == new_abs {
        return Ok(());
    }

    let new_parent = new_abs.parent().ok_or_else(|| {
        AppError::InvalidPath(format!(
            "Target path has no parent directory: {}",
            new_abs.display()
        ))
    })?;
    std::fs::create_dir_all(new_parent)?;

    if std::fs::symlink_metadata(new_abs).is_ok() {
        let old_canon = dunce::canonicalize(old_abs)?;
        let new_canon = dunce::canonicalize(new_abs)?;
        let same_dir = old_abs.parent().and_then(|p| dunce::canonicalize(p).ok())
            == Some(dunce::canonicalize(new_parent)?);
        let same_name_ci = old_abs
            .file_name()
            .zip(new_abs.file_name())
            .map(|(a, b)| a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy()))
            .unwrap_or(false);

        if same_dir && same_name_ci && old_canon == new_canon {
            // Case-only rename on case-insensitive FS (e.g. Windows NTFS):
            // bounce through a unique temporary filename in the same directory.
            let tmp_path = new_parent.join(format!(".nyatat-rename-{}", Ulid::new()));
            rename_with_retry(old_abs, &tmp_path)?;
            if let Err(err) = rename_with_retry(&tmp_path, new_abs) {
                let _ = rename_with_retry(&tmp_path, old_abs);
                return Err(err);
            }
            return Ok(());
        }

        return Err(AppError::IoError(format!(
            "Target path already exists: {}",
            new_abs.display()
        )));
    }

    rename_with_retry(old_abs, new_abs)
}

#[derive(Default)]
struct TreeNodeBuilder {
    dirs: HashMap<String, TreeNodeBuilder>,
    files: Vec<String>,
}

impl TreeNodeBuilder {
    fn insert(&mut self, parts: &[&str], is_dir: bool) {
        let Some((&first, rest)) = parts.split_first() else {
            return;
        };
        if rest.is_empty() && !is_dir {
            self.files.push(first.to_string());
        } else {
            let child = self.dirs.entry(first.to_string()).or_default();
            if !rest.is_empty() {
                child.insert(rest, is_dir);
            }
        }
    }

    fn into_nodes(self, prefix: &str) -> Vec<FileTreeNode> {
        let mut dir_nodes: Vec<FileTreeNode> = self
            .dirs
            .into_iter()
            .map(|(name, child)| {
                let rel_path = if prefix.is_empty() {
                    name.clone()
                } else {
                    format!("{prefix}/{name}")
                };
                let children = child.into_nodes(&rel_path);
                FileTreeNode {
                    name,
                    rel_path,
                    is_dir: true,
                    icon: None,
                    is_pinned: None,
                    children: Some(children),
                }
            })
            .collect();

        dir_nodes.sort_by(|a, b| {
            a.name
                .to_lowercase()
                .cmp(&b.name.to_lowercase())
                .then_with(|| a.name.cmp(&b.name))
        });

        let mut file_names = self.files;
        file_names.sort_by(|a, b| {
            a.to_lowercase()
                .cmp(&b.to_lowercase())
                .then_with(|| a.cmp(b))
        });

        let file_nodes = file_names.into_iter().map(|name| {
            let rel_path = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            FileTreeNode {
                name,
                rel_path,
                is_dir: false,
                icon: None,
                is_pinned: None,
                children: None,
            }
        });

        dir_nodes.extend(file_nodes);
        dir_nodes
    }
}

fn has_hidden_or_reserved_segment(parts: &[OsString], target_is_dir: bool) -> bool {
    for (idx, part) in parts.iter().enumerate() {
        let name = part.to_string_lossy();
        if name.starts_with('.') {
            return true;
        }
        let is_dir_segment = idx + 1 < parts.len() || target_is_dir;
        if is_dir_segment && matches!(name.as_ref(), ".git" | ".nyatat" | "assets") {
            return true;
        }
    }
    false
}

/// Returns `true` if `rel_path` is a dotfile, inside `.git`/`.nyatat`/`assets`, or ignored by `.nyatatignore`.
pub fn is_ignored_path(root: &Path, rel_path: &str) -> Result<bool, AppError> {
    let clean_parts = validate_rel_path(rel_path)?;
    let canon_root = canonicalize_root(root)?;
    let resolved = resolve_safe_path(&canon_root, rel_path, false)?;
    let is_dir = rel_path.ends_with('/') || resolved.is_dir();

    if has_hidden_or_reserved_segment(&clean_parts, is_dir) {
        return Ok(true);
    }

    if let Ok(resolved_rel) = resolved.strip_prefix(&canon_root) {
        let resolved_parts: Vec<OsString> = resolved_rel
            .components()
            .filter_map(|c| match c {
                Component::Normal(s) => Some(s.to_os_string()),
                _ => None,
            })
            .collect();
        if has_hidden_or_reserved_segment(&resolved_parts, is_dir) {
            return Ok(true);
        }
    }

    let mut ignore_dirs = vec![canon_root.clone()];
    let mut cur = canon_root.clone();
    if let Ok(resolved_rel) = resolved.strip_prefix(&canon_root) {
        let comps: Vec<_> = resolved_rel.components().collect();
        for comp in comps.iter().take(comps.len().saturating_sub(1)) {
            if let Component::Normal(seg) = comp {
                cur.push(seg);
                ignore_dirs.push(cur.clone());
            }
        }
    }

    let mut ignored = false;
    for dir in ignore_dirs {
        let ignore_file = dir.join(".nyatatignore");
        if !ignore_file.is_file() {
            continue;
        }
        let mut builder = GitignoreBuilder::new(&dir);
        if let Some(err) = builder.add(&ignore_file) {
            return Err(AppError::IoError(err.to_string()));
        }
        let gitignore = builder
            .build()
            .map_err(|e| AppError::IoError(e.to_string()))?;
        match gitignore.matched_path_or_any_parents(&resolved, is_dir) {
            ignore::Match::Ignore(_) => ignored = true,
            ignore::Match::Whitelist(_) => ignored = false,
            ignore::Match::None => {}
        }
    }
    Ok(ignored)
}

/// Scans `root` into a sorted `FileTreeNode` tree, honoring `.nyatatignore` and hiding `.git`, `.nyatat`, `assets`, and dotfiles.
pub fn scan_workspace_tree(root: &Path) -> Result<Vec<FileTreeNode>, AppError> {
    let canon_root = canonicalize_root(root)?;

    let mut builder = WalkBuilder::new(&canon_root);
    builder
        .hidden(true)
        .parents(false)
        .ignore(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .require_git(false)
        .add_custom_ignore_filename(".nyatatignore")
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            if name.starts_with('.') {
                return false;
            }
            if entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false)
                && matches!(name.as_ref(), ".git" | ".nyatat" | "assets")
            {
                return false;
            }
            true
        });

    let mut tree = TreeNodeBuilder::default();
    for result in builder.build() {
        let entry = result.map_err(|e| AppError::IoError(e.to_string()))?;
        if entry.depth() == 0 {
            continue;
        }
        let is_dir = entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false);
        if !is_dir {
            let is_md = entry
                .path()
                .extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("md"))
                .unwrap_or(false);
            if !is_md {
                continue;
            }
        }

        let rel = entry
            .path()
            .strip_prefix(&canon_root)
            .map_err(|e| AppError::IoError(e.to_string()))?;
        let parts: Vec<String> = rel
            .components()
            .filter_map(|c| match c {
                Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
                _ => None,
            })
            .collect();
        let part_refs: Vec<&str> = parts.iter().map(String::as_str).collect();
        tree.insert(&part_refs, is_dir);
    }

    Ok(tree.into_nodes(""))
}

/// Moves `abs_path` to the OS recycle bin / trash.
pub fn trash_path(abs_path: &Path) -> Result<(), AppError> {
    if std::fs::symlink_metadata(abs_path).is_err() {
        return Err(AppError::NotFound(format!(
            "Path not found: {}",
            abs_path.display()
        )));
    }
    trash::delete(abs_path).map_err(|e| AppError::IoError(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn test_rejects_path_traversal() {
        let root = tempdir().unwrap();
        assert!(matches!(
            resolve_safe_path(root.path(), "../../etc/passwd", false),
            Err(AppError::InvalidPath(_))
        ));
        assert!(matches!(
            resolve_safe_path(root.path(), "..\\Windows\\win.ini", false),
            Err(AppError::InvalidPath(_))
        ));
        assert!(matches!(
            resolve_safe_path(root.path(), "C:\\Users\\test.md", false),
            Err(AppError::InvalidPath(_))
        ));
        assert!(matches!(
            resolve_safe_path(root.path(), "C:test.md", false),
            Err(AppError::InvalidPath(_))
        ));
        assert!(matches!(
            resolve_safe_path(root.path(), "/etc/passwd", false),
            Err(AppError::InvalidPath(_))
        ));
        assert!(matches!(
            resolve_safe_path(root.path(), "", false),
            Err(AppError::InvalidPath(_))
        ));
    }

    #[test]
    fn test_rejects_symlink_escape() {
        let workspace = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let outside_file = outside.path().join("secret.md");
        fs::write(&outside_file, "secret").unwrap();

        let link_path = workspace.path().join("escape_dir");
        #[cfg(windows)]
        let link_created = std::os::windows::fs::symlink_dir(outside.path(), &link_path).is_ok()
            || std::process::Command::new("cmd")
                .args([
                    "/C",
                    "mklink",
                    "/J",
                    &link_path.to_string_lossy(),
                    &outside.path().to_string_lossy(),
                ])
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false);
        #[cfg(unix)]
        let link_created = std::os::unix::fs::symlink(outside.path(), &link_path).is_ok();

        if link_created {
            assert!(matches!(
                resolve_safe_path(workspace.path(), "escape_dir/secret.md", true),
                Err(AppError::SymlinkEscape(_))
            ));
            assert!(matches!(
                resolve_safe_path(workspace.path(), "escape_dir/new_note.md", false),
                Err(AppError::SymlinkEscape(_))
            ));
        } else {
            let outside_canon = dunce::canonicalize(outside.path()).unwrap();
            let workspace_canon = dunce::canonicalize(workspace.path()).unwrap();
            assert!(matches!(
                ensure_within_root(&workspace_canon, &outside_canon),
                Err(AppError::SymlinkEscape(_))
            ));
        }
    }

    #[test]
    fn test_crlf_and_bom_normalization() {
        let raw = b"\xEF\xBB\xBFhello\r\nworld";
        let normalized = normalize_lf_and_strip_bom(raw).unwrap();
        assert_eq!(normalized, "hello\nworld");

        let plain_lf = normalize_lf_and_strip_bom(b"hello\nworld").unwrap();
        assert_eq!(sha256_hex(&normalized), sha256_hex(&plain_lf));
    }

    #[test]
    fn test_windows_illegal_filename_sanitization() {
        assert_eq!(
            sanitize_filename_stem("Meeting: Review Q4?"),
            ("Meeting - Review Q4".to_string(), true)
        );
        assert_eq!(
            sanitize_filename_stem("Normal Title"),
            ("Normal Title".to_string(), false)
        );
        assert_eq!(
            sanitize_filename_stem("???"),
            ("Untitled".to_string(), true)
        );
        assert_eq!(
            sanitize_filename_stem("..."),
            ("Untitled".to_string(), true)
        );
        assert_eq!(
            sanitize_filename_stem("CON"),
            ("CON_".to_string(), true)
        );
    }

    #[test]
    fn test_case_only_rename_on_same_dir() {
        let dir = tempdir().unwrap();
        let plan_upper = dir.path().join("Plan.md");
        let plan_lower = dir.path().join("plan.md");
        let other = dir.path().join("Other.md");

        atomic_write_lf(&plan_upper, "# Plan\n").unwrap();
        atomic_write_lf(&other, "# Other\n").unwrap();

        // Case-only rename must succeed without deleting the file.
        atomic_rename_file(&plan_upper, &plan_lower).unwrap();
        assert!(plan_lower.exists());
        assert_eq!(
            dunce::canonicalize(&plan_lower)
                .unwrap()
                .file_name()
                .unwrap()
                .to_string_lossy(),
            "plan.md"
        );
        assert_eq!(read_note_raw(&plan_lower).unwrap(), "# Plan\n");

        // Renaming onto a distinct existing file must fail cleanly.
        assert!(matches!(
            atomic_rename_file(&plan_lower, &other),
            Err(AppError::IoError(_))
        ));
        assert_eq!(read_note_raw(&other).unwrap(), "# Other\n");
    }

    #[test]
    fn test_nyatatignore_excludes_private_folder() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join(".nyatatignore"), "Private/\n").unwrap();
        fs::create_dir_all(dir.path().join("Private")).unwrap();
        fs::create_dir_all(dir.path().join("Notes")).unwrap();
        fs::create_dir_all(dir.path().join(".git")).unwrap();
        fs::create_dir_all(dir.path().join(".nyatat")).unwrap();
        fs::create_dir_all(dir.path().join("assets")).unwrap();

        fs::write(dir.path().join("Private/Secret.md"), "top secret").unwrap();
        fs::write(dir.path().join("Notes/Public.md"), "hello").unwrap();
        fs::write(dir.path().join("Notes/image.png"), "binary").unwrap();
        fs::write(dir.path().join(".git/ignored.md"), "git").unwrap();
        fs::write(dir.path().join(".nyatat/ignored.md"), "meta").unwrap();
        fs::write(dir.path().join("assets/ignored.md"), "asset").unwrap();
        fs::write(dir.path().join("Root.md"), "root").unwrap();

        let tree = scan_workspace_tree(dir.path()).unwrap();
        let names: Vec<&str> = tree.iter().map(|n| n.name.as_str()).collect();
        assert!(!names.contains(&"Private"));
        assert!(!names.contains(&".git"));
        assert!(!names.contains(&".nyatat"));
        assert!(!names.contains(&"assets"));
        assert!(names.contains(&"Notes"));
        assert!(names.contains(&"Root.md"));

        let notes_dir = tree.iter().find(|n| n.name == "Notes").unwrap();
        let children = notes_dir.children.as_ref().unwrap();
        assert_eq!(children.len(), 1);
        assert_eq!(children[0].rel_path, "Notes/Public.md");
    }

    #[test]
    fn test_file_size_cap_10mb() {
        let dir = tempdir().unwrap();
        let big_file = dir.path().join("huge.md");
        let data = vec![b'a'; MAX_NOTE_BYTES + 1];
        fs::write(&big_file, data).unwrap();

        assert!(matches!(
            read_note_raw(&big_file),
            Err(AppError::FileTooLarge {
                max_bytes: 10_485_760,
                ..
            })
        ));
    }

    #[test]
    fn test_error_serialization_matches_spec() {
        let cases: Vec<(AppError, &str)> = vec![
            (AppError::WorkspaceNotOpen("w".into()), "WORKSPACE_NOT_OPEN"),
            (AppError::InvalidPath("p".into()), "INVALID_PATH"),
            (AppError::SymlinkEscape("s".into()), "SYMLINK_ESCAPE"),
            (AppError::IgnoredPath("i".into()), "IGNORED_PATH"),
            (AppError::NotFound("n".into()), "NOT_FOUND"),
            (AppError::InvalidLineTask("l".into()), "INVALID_LINE_TASK"),
            (AppError::IoError("io".into()), "IO_ERROR"),
            (AppError::DbError("db".into()), "DB_ERROR"),
            (AppError::ParseError("pa".into()), "PARSE_ERROR"),
            (AppError::AiError("ai".into()), "AI_ERROR"),
            (AppError::NetworkBlocked("nb".into()), "NETWORK_BLOCKED"),
        ];
        for (err, expected_code) in cases {
            let json = serde_json::to_value(&err).unwrap();
            assert_eq!(json["code"], expected_code);
            assert!(json["message"].is_string());
        }

        let conflict = AppError::ConflictDetected {
            message: "hash mismatch".to_string(),
            disk_hash: "abc".to_string(),
            disk_content: "body".to_string(),
        };
        let json = serde_json::to_value(&conflict).unwrap();
        assert_eq!(json["code"], "CONFLICT_DETECTED");
        assert_eq!(json["message"], "hash mismatch");
        assert_eq!(json["diskHash"], "abc");
        assert_eq!(json["diskContent"], "body");

        let too_large = AppError::FileTooLarge {
            message: "too big".to_string(),
            max_bytes: 10_485_760,
        };
        let json2 = serde_json::to_value(&too_large).unwrap();
        assert_eq!(json2["code"], "FILE_TOO_LARGE");
        assert_eq!(json2["message"], "too big");
        assert_eq!(json2["maxBytes"], 10_485_760);
    }

    #[test]
    fn test_resolve_safe_path_valid_existing_and_non_existing() {
        let root = tempdir().unwrap();
        let existing = root.path().join("Notes/Hello.md");
        atomic_write_lf(&existing, "hi").unwrap();

        let resolved_exist = resolve_safe_path(root.path(), "Notes/Hello.md", true).unwrap();
        assert_eq!(resolved_exist, dunce::canonicalize(&existing).unwrap());

        let resolved_new = resolve_safe_path(root.path(), "Notes/Sub/New.md", false).unwrap();
        assert!(resolved_new.starts_with(dunce::canonicalize(root.path()).unwrap()));
        assert!(resolved_new.ends_with(Path::new("Notes").join("Sub").join("New.md")));

        // Resolving an existing path with must_exist=false must preserve requested leaf casing
        // so case-only renames on case-insensitive filesystems (NTFS) do not collapse to old_abs.
        let resolved_case = resolve_safe_path(root.path(), "Notes/hello.md", false).unwrap();
        assert_eq!(
            resolved_case.file_name().and_then(|n| n.to_str()),
            Some("hello.md")
        );

        assert!(matches!(
            trash_path(&root.path().join("Missing.md")),
            Err(AppError::NotFound(_))
        ));
    }

    #[test]
    fn test_is_ignored_path_matches_nyatatignore_and_dotfiles() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join(".nyatatignore"), "Private/\n*.secret.md\n").unwrap();
        fs::create_dir_all(dir.path().join("Private")).unwrap();
        fs::create_dir_all(dir.path().join("Notes")).unwrap();
        fs::create_dir_all(dir.path().join(".git")).unwrap();
        fs::create_dir_all(dir.path().join(".nyatat")).unwrap();
        fs::create_dir_all(dir.path().join("assets")).unwrap();

        fs::create_dir_all(dir.path().join("Notes/Sub")).unwrap();
        fs::write(dir.path().join("Notes/Sub/.nyatatignore"), "LocalSecret.md\n").unwrap();

        assert!(is_ignored_path(dir.path(), "Private/Secret.md").unwrap());
        assert!(!is_ignored_path(dir.path(), "Notes/Public.md").unwrap());
        assert!(is_ignored_path(dir.path(), "Notes/draft.secret.md").unwrap());
        assert!(is_ignored_path(dir.path(), "Notes/Sub/LocalSecret.md").unwrap());
        assert!(!is_ignored_path(dir.path(), "Notes/Sub/Visible.md").unwrap());
        assert!(!is_ignored_path(dir.path(), "LocalSecret.md").unwrap());
        assert!(is_ignored_path(dir.path(), ".git/config").unwrap());
        assert!(is_ignored_path(dir.path(), ".nyatat/index.db").unwrap());
        assert!(is_ignored_path(dir.path(), ".DS_Store").unwrap());
        assert!(is_ignored_path(dir.path(), "Notes/.hidden.md").unwrap());
        assert!(is_ignored_path(dir.path(), "assets/photo.png").unwrap());

        assert!(matches!(
            is_ignored_path(dir.path(), "../escape.md"),
            Err(AppError::InvalidPath(_))
        ));
        assert!(matches!(
            is_ignored_path(dir.path(), ""),
            Err(AppError::InvalidPath(_))
        ));
    }
}
