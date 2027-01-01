//! Shared Antigravity MCP setup and Basic Memory import helpers.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use ignore::WalkBuilder;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::db::IndexDb;
use crate::error::AppError;
use crate::fs_ops::{
    atomic_write_lf, normalize_lf_and_strip_bom, resolve_safe_path, MAX_NOTE_BYTES,
};
use crate::parser::parse_note_content;

pub const NYATAT_RULE_FILENAME: &str = "nyatat-memory.md";

const NYATAT_MEMORY_RULE_CONTENT: &str = r#"# Nyatat Primary Memory Rules

Use **Nyatat** MCP tools (`mcp_nyatat_*` or `nyatat` MCP server) as your primary persistent memory for this machine.

## 1. Recall at Task Start
- Before starting a non-trivial task, debugging an issue, or resuming work in a project, call `search_notes` (with project name or topic) or `list_tree` to recall prior architectural decisions, bugfix root causes, conventions, and user preferences.
- Use `read_note` for full content and `get_backlinks` to follow related notes.

## 2. Automatic Recording
- At the end of any meaningful task, feature implementation, bugfix, or architectural decision, record a concise, high-signal note in Nyatat automatically — do not wait to be asked.
- Organize notes cleanly using `[[wikilinks]]`:
  - `Memory/projects/<project-name>/decisions/` — architectural choices and rationale
  - `Memory/projects/<project-name>/bugfixes/` — symptoms, root cause, fix, and verification
  - `Memory/projects/<project-name>/sessions/` — concise progress/handoff notes
  - `Memory/preferences/` — recurring coding style, tooling, and workflow preferences
- Prefer `create_note` with `content` for new notes, or `update_note` (passing `expectedHash`) to append/update existing notes.
- Skip recording only for trivial one-off Q&A that produced no decisions, code changes, or new project knowledge.

## 3. Legacy Basic Memory
- Existing notes imported from `basic-memory` live under `Memory/` in the Nyatat vault.
"#;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpIntegrationStatus {
    pub connected: bool,
    pub config_path: String,
    pub binary_path: Option<String>,
    pub configured_workspace: Option<String>,
    pub rule_installed: bool,
    pub rule_path: String,
    pub basic_memory_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BasicMemoryImportResult {
    pub source_path: String,
    pub target_folder: String,
    pub imported: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
}

pub fn antigravity_mcp_config_path(home_dir: &Path) -> PathBuf {
    home_dir
        .join(".gemini")
        .join("antigravity")
        .join("mcp_config.json")
}

pub fn antigravity_rule_path(home_dir: &Path) -> PathBuf {
    home_dir
        .join(".gemini")
        .join("config")
        .join("rules")
        .join(NYATAT_RULE_FILENAME)
}

/// Detects the user's local Basic Memory folder from `~/.basic-memory/config.json` or `~/basic-memory`.
pub fn detect_basic_memory_dir(home_dir: &Path) -> Option<PathBuf> {
    let config_path = home_dir.join(".basic-memory").join("config.json");
    if let Ok(raw) = fs::read_to_string(&config_path) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            let default_project = val
                .get("default_project")
                .and_then(Value::as_str)
                .unwrap_or("main");
            if let Some(path_str) = val
                .get("projects")
                .and_then(|p| p.get(default_project))
                .and_then(|proj| proj.get("path"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let p = PathBuf::from(path_str);
                if p.is_dir() {
                    return Some(p);
                }
            }
        }
    }

    let fallback = home_dir.join("basic-memory");
    if fallback.is_dir() {
        return Some(fallback);
    }
    None
}

/// Inspects Antigravity's `mcp_config.json`, rule file, and Basic Memory folder.
pub fn inspect_antigravity_mcp(home_dir: &Path) -> McpIntegrationStatus {
    let config_path = antigravity_mcp_config_path(home_dir);
    let rule_path = antigravity_rule_path(home_dir);
    let rule_installed = rule_path.is_file();
    let basic_memory_path =
        detect_basic_memory_dir(home_dir).map(|p| p.to_string_lossy().into_owned());

    let mut connected = false;
    let mut binary_path = None;
    let mut configured_workspace = None;

    if let Ok(raw) = fs::read_to_string(&config_path) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(entry) = val.get("mcpServers").and_then(|s| s.get("nyatat")) {
                connected = true;
                binary_path = entry
                    .get("command")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                if let Some(args) = entry.get("args").and_then(Value::as_array) {
                    let str_args: Vec<&str> = args.iter().filter_map(Value::as_str).collect();
                    let mut i = 0;
                    while i < str_args.len() {
                        if str_args[i] == "--workspace" {
                            if let Some(ws) = str_args.get(i + 1) {
                                configured_workspace = Some((*ws).to_string());
                            }
                            break;
                        } else if let Some(ws) = str_args[i].strip_prefix("--workspace=") {
                            configured_workspace = Some(ws.to_string());
                            break;
                        }
                        i += 1;
                    }
                }
            }
        }
    }

    McpIntegrationStatus {
        connected,
        config_path: config_path.to_string_lossy().into_owned(),
        binary_path,
        configured_workspace,
        rule_installed,
        rule_path: rule_path.to_string_lossy().into_owned(),
        basic_memory_path,
    }
}

/// Registers (or updates) the `nyatat` MCP server entry in Antigravity's `mcp_config.json`,
/// preserving all other configured MCP servers. Optionally installs the auto-memory global rule.
pub fn setup_antigravity_mcp(
    home_dir: &Path,
    binary_path: &Path,
    workspace: Option<&Path>,
    install_rule: bool,
) -> Result<McpIntegrationStatus, AppError> {
    let config_path = antigravity_mcp_config_path(home_dir);
    if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent)?;
    }

    let mut root_obj: Map<String, Value> = if config_path.is_file() {
        let raw = fs::read_to_string(&config_path)?;
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            Map::new()
        } else {
            match serde_json::from_str::<Value>(trimmed) {
                Ok(Value::Object(map)) => map,
                Ok(_) => {
                    return Err(AppError::InvalidPath(format!(
                        "Expected JSON object in {}",
                        config_path.display()
                    )));
                }
                Err(err) => {
                    return Err(AppError::IoError(format!(
                        "Failed to parse {}: {err}",
                        config_path.display()
                    )));
                }
            }
        }
    } else {
        Map::new()
    };

    let mut servers = match root_obj.remove("mcpServers") {
        Some(Value::Object(map)) => map,
        Some(_) => {
            return Err(AppError::InvalidPath(format!(
                "Expected 'mcpServers' object in {}",
                config_path.display()
            )));
        }
        None => Map::new(),
    };

    let mut args = vec![Value::String("mcp".to_string())];
    if let Some(ws) = workspace {
        args.push(Value::String("--workspace".to_string()));
        args.push(Value::String(ws.to_string_lossy().into_owned()));
    }

    servers.insert(
        "nyatat".to_string(),
        json!({
            "command": binary_path.to_string_lossy().into_owned(),
            "args": args
        }),
    );
    root_obj.insert("mcpServers".to_string(), Value::Object(servers));

    let serialized = serde_json::to_string_pretty(&Value::Object(root_obj))
        .map_err(|e| AppError::IoError(format!("Failed to serialize mcp_config.json: {e}")))?;
    atomic_write_lf(&config_path, &format!("{serialized}\n"))?;

    if install_rule {
        let rule_path = antigravity_rule_path(home_dir);
        if let Some(parent) = rule_path.parent() {
            fs::create_dir_all(parent)?;
        }
        atomic_write_lf(&rule_path, NYATAT_MEMORY_RULE_CONTENT)?;
    }

    Ok(inspect_antigravity_mcp(home_dir))
}

fn sanitize_target_folder(target_folder: &str) -> Result<String, AppError> {
    let trimmed = target_folder.trim().trim_matches('/').trim_matches('\\');
    if trimmed.is_empty() || trimmed == "." {
        return Ok(String::new());
    }
    let normalized = trimmed.replace('\\', "/");
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
            return Err(AppError::InvalidPath(format!(
                "Invalid target folder segment in: {target_folder}"
            )));
        }
    }
    Ok(normalized)
}

fn file_meta_ms_size(abs_path: &Path) -> (i64, i64) {
    match fs::metadata(abs_path) {
        Ok(meta) => {
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
                .unwrap_or(0);
            let file_size = i64::try_from(meta.len()).unwrap_or(i64::MAX);
            (mtime_ms, file_size)
        }
        Err(_) => (0, 0),
    }
}

/// Non-destructively copies markdown notes from a Basic Memory directory into `<workspace>/<target_folder>`
/// and indexes every imported note in SQLite `db`.
pub fn import_basic_memory_dir(
    source_dir: &Path,
    workspace_root: &Path,
    db: &IndexDb,
    target_folder: &str,
    overwrite: bool,
) -> Result<BasicMemoryImportResult, AppError> {
    if !source_dir.is_dir() {
        return Err(AppError::NotFound(format!(
            "Basic Memory directory not found: {}",
            source_dir.display()
        )));
    }
    let clean_target = sanitize_target_folder(target_folder)?;

    let mut imported = 0usize;
    let mut skipped = 0usize;
    let mut errors = Vec::new();

    let mut builder = WalkBuilder::new(source_dir);
    builder
        .hidden(true)
        .parents(false)
        .ignore(false)
        .git_ignore(false)
        .git_global(false)
        .git_exclude(false)
        .require_git(false)
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            !name.starts_with('.')
        });

    for result in builder.build() {
        let entry = match result {
            Ok(e) => e,
            Err(err) => {
                errors.push(format!("Walk error: {err}"));
                continue;
            }
        };
        if entry.depth() == 0 || !entry.file_type().map(|ft| ft.is_file()).unwrap_or(false) {
            continue;
        }
        let is_md = entry
            .path()
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("md"))
            .unwrap_or(false);
        if !is_md {
            continue;
        }

        let rel = match entry.path().strip_prefix(source_dir) {
            Ok(r) => r,
            Err(err) => {
                errors.push(format!(
                    "Failed to compute relative path for {}: {err}",
                    entry.path().display()
                ));
                continue;
            }
        };

        let parts: Vec<String> = rel
            .components()
            .filter_map(|c| match c {
                Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
                _ => None,
            })
            .collect();
        if parts.is_empty() {
            continue;
        }
        let sub_rel = parts.join("/");
        let dest_rel = if clean_target.is_empty() {
            sub_rel
        } else {
            format!("{clean_target}/{sub_rel}")
        };

        let dest_abs = match resolve_safe_path(workspace_root, &dest_rel, false) {
            Ok(p) => p,
            Err(err) => {
                errors.push(format!("{dest_rel}: {err}"));
                continue;
            }
        };

        if !overwrite && fs::symlink_metadata(&dest_abs).is_ok() {
            skipped += 1;
            continue;
        }

        let raw_bytes = match fs::read(entry.path()) {
            Ok(b) => b,
            Err(err) => {
                errors.push(format!("{dest_rel}: read failed: {err}"));
                continue;
            }
        };
        if raw_bytes.len() > MAX_NOTE_BYTES {
            errors.push(format!(
                "{dest_rel}: skipped because size {} exceeds {MAX_NOTE_BYTES} bytes",
                raw_bytes.len()
            ));
            continue;
        }

        let normalized = match normalize_lf_and_strip_bom(&raw_bytes) {
            Ok(s) => s,
            Err(err) => {
                errors.push(format!("{dest_rel}: {err}"));
                continue;
            }
        };

        let content_hash = match atomic_write_lf(&dest_abs, &normalized) {
            Ok(h) => h,
            Err(err) => {
                errors.push(format!("{dest_rel}: write failed: {err}"));
                continue;
            }
        };

        let (mtime_ms, file_size) = file_meta_ms_size(&dest_abs);
        let parsed = parse_note_content(&dest_rel, &normalized);
        if let Err(err) = db.upsert_page(&dest_rel, mtime_ms, file_size, &content_hash, &parsed, false) {
            errors.push(format!("{dest_rel}: index failed: {err}"));
            continue;
        }

        imported += 1;
    }

    Ok(BasicMemoryImportResult {
        source_path: source_dir.to_string_lossy().into_owned(),
        target_folder: clean_target,
        imported,
        skipped,
        errors,
    })
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::*;
    use crate::fs_ops::resolve_safe_path;

    #[test]
    fn test_setup_antigravity_mcp_preserves_existing_servers_and_writes_rule() {
        let home = tempdir().unwrap();
        let cfg_path = antigravity_mcp_config_path(home.path());
        fs::create_dir_all(cfg_path.parent().unwrap()).unwrap();
        fs::write(
            &cfg_path,
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "existing": {
                        "command": "foo",
                        "args": ["bar"]
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let status = setup_antigravity_mcp(
            home.path(),
            Path::new("C:\\bin\\nyatat.exe"),
            Some(Path::new("D:\\Vault")),
            true,
        )
        .unwrap();

        assert!(status.connected);
        assert!(status.rule_installed);
        assert_eq!(status.binary_path.as_deref(), Some("C:\\bin\\nyatat.exe"));
        assert_eq!(status.configured_workspace.as_deref(), Some("D:\\Vault"));

        let saved: Value = serde_json::from_str(&fs::read_to_string(&cfg_path).unwrap()).unwrap();
        assert_eq!(saved["mcpServers"]["existing"]["command"], "foo");
        assert_eq!(saved["mcpServers"]["nyatat"]["args"], json!(["mcp", "--workspace", "D:\\Vault"]));
        assert!(antigravity_rule_path(home.path()).is_file());
    }

    #[test]
    fn test_detect_and_import_basic_memory_dir() {
        let home = tempdir().unwrap();
        let bm_dir = home.path().join("basic-memory");
        fs::create_dir_all(bm_dir.join("projects/demo")).unwrap();
        fs::create_dir_all(bm_dir.join(".hidden")).unwrap();
        fs::write(bm_dir.join("projects/demo/Arch.md"), "# Arch\n\nNotes here.\n").unwrap();
        fs::write(bm_dir.join(".hidden/secret.md"), "ignore me").unwrap();

        let detected = detect_basic_memory_dir(home.path());
        assert_eq!(detected.as_deref(), Some(bm_dir.as_path()));

        let vault = tempdir().unwrap();
        let cache = tempdir().unwrap();
        let (db, _) = IndexDb::open_or_recover(&cache.path().join("index.db")).unwrap();

        let res1 = import_basic_memory_dir(&bm_dir, vault.path(), &db, "Memory", false).unwrap();
        assert_eq!(res1.imported, 1);
        assert_eq!(res1.skipped, 0);
        assert!(res1.errors.is_empty());

        let dest = resolve_safe_path(vault.path(), "Memory/projects/demo/Arch.md", true).unwrap();
        assert!(dest.is_file());

        // Hidden file must not be imported
        let hidden_dest = vault.path().join("Memory/.hidden/secret.md");
        assert!(!hidden_dest.exists());

        // Second import skips existing file when overwrite == false
        let res2 = import_basic_memory_dir(&bm_dir, vault.path(), &db, "Memory", false).unwrap();
        assert_eq!(res2.imported, 0);
        assert_eq!(res2.skipped, 1);

        // Search finds imported note
        let hits = db.search_notes("Arch", None, None, 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].rel_path, "Memory/projects/demo/Arch.md");
    }
}
