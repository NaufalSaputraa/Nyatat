use chrono::Local;
use nyatat_core::error::AppError;
use nyatat_core::fs_ops::{read_note_raw, resolve_safe_path, sanitize_filename_stem, sha256_hex};
use nyatat_core::models::{
    NoteDocument, Priority, SaveNoteResult, SmartInputKind, SmartInputPreview, TaskItem,
    ToggleTaskResult,
};
use nyatat_core::parser::{apply_frontmatter_patch, flip_inline_task_line, parse_note_content};
use serde::{Deserialize, Serialize};

use crate::commands::notes::{
    mutate_note_properties_with_disk_check, read_note_impl, rel_stem, resolve_unique_note_path,
};
use crate::commands::workspace::open_daily_note_impl;
use crate::state::{
    ensure_main_window, ensure_note_rel_path, ensure_quick_capture_or_main_window, run_blocking,
    write_and_index_note, AppState, WorkspaceState,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartCaptureResult {
    pub created_paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertToTaskResult {
    pub task_note: NoteDocument,
    pub updated_source_hash: String,
}

pub fn list_folder_items_impl(
    ws: &WorkspaceState,
    folder_rel_path: &str,
) -> Result<Vec<TaskItem>, AppError> {
    let clean = folder_rel_path.trim().trim_matches('/');
    if !clean.is_empty() {
        ensure_note_rel_path(clean)?;
        resolve_safe_path(&ws.root, clean, false)?;
    }
    ws.db.list_folder_items(clean)
}

pub fn list_all_tasks_impl(ws: &WorkspaceState) -> Result<Vec<TaskItem>, AppError> {
    ws.db.list_all_tasks()
}

pub fn toggle_inline_task_impl(
    ws: &WorkspaceState,
    rel_path: &str,
    line_index: usize,
    expected_hash: &str,
) -> Result<ToggleTaskResult, AppError> {
    ensure_note_rel_path(rel_path)?;
    let abs_path = resolve_safe_path(&ws.root, rel_path, true)?;
    let disk_raw = read_note_raw(&abs_path)?;
    let disk_hash = sha256_hex(&disk_raw);
    if disk_hash != expected_hash {
        return Err(AppError::ConflictDetected {
            message: format!("Note '{rel_path}' was modified externally"),
            disk_hash,
            disk_content: disk_raw,
        });
    }

    let (new_content, is_done) = flip_inline_task_line(&disk_raw, line_index)?;
    let saved = write_and_index_note(ws, rel_path, &abs_path, &new_content, false)?;
    Ok(ToggleTaskResult {
        new_content_hash: saved.content_hash,
        is_done,
    })
}

pub fn update_note_properties_impl(
    ws: &WorkspaceState,
    rel_path: &str,
    patch: &serde_json::Map<String, serde_json::Value>,
    expected_hash: &str,
) -> Result<SaveNoteResult, AppError> {
    mutate_note_properties_with_disk_check(ws, rel_path, expected_hash, patch)
}

fn priority_str(priority: Priority) -> &'static str {
    match priority {
        Priority::High => "high",
        Priority::Medium => "medium",
        Priority::Low => "low",
    }
}

fn build_capture_frontmatter(
    item: &SmartInputPreview,
    include_title: Option<&str>,
    include_status: bool,
) -> Result<String, AppError> {
    let mut fm = serde_json::Map::new();
    if let Some(title) = include_title {
        fm.insert(
            "title".to_string(),
            serde_json::Value::String(title.to_string()),
        );
    }
    if include_status {
        fm.insert(
            "status".to_string(),
            serde_json::Value::String("To Do".to_string()),
        );
    }
    if let Some(due) = item.due_date.as_deref().filter(|s| !s.is_empty()) {
        fm.insert(
            "due_date".to_string(),
            serde_json::Value::String(due.to_string()),
        );
    }
    if let Some(rem) = item.reminder_at.as_deref().filter(|s| !s.is_empty()) {
        fm.insert(
            "reminder_at".to_string(),
            serde_json::Value::String(rem.to_string()),
        );
    }
    if let Some(prio) = item.priority {
        fm.insert(
            "priority".to_string(),
            serde_json::Value::String(priority_str(prio).to_string()),
        );
    }
    if let Some(rec) = item.recurrence.as_deref().filter(|s| !s.is_empty()) {
        fm.insert(
            "recurrence".to_string(),
            serde_json::Value::String(rec.to_string()),
        );
    }
    if !item.tags.is_empty() {
        fm.insert(
            "tags".to_string(),
            serde_json::Value::Array(
                item.tags
                    .iter()
                    .map(|t| serde_json::Value::String(t.clone()))
                    .collect(),
            ),
        );
    }
    if fm.is_empty() {
        return Ok(String::new());
    }
    apply_frontmatter_patch("", &fm)
}

pub fn smart_capture_impl(
    ws: &WorkspaceState,
    items: &[SmartInputPreview],
) -> Result<SmartCaptureResult, AppError> {
    let mut created_paths = Vec::with_capacity(items.len());

    for item in items {
        let default_folder = match item.kind {
            SmartInputKind::Note => "Inbox",
            SmartInputKind::Task | SmartInputKind::Reminder => "Tasks",
        };
        let folder = {
            let trimmed = item.target_folder.trim().trim_matches('/');
            if trimmed.is_empty() {
                default_folder.to_string()
            } else {
                trimmed.to_string()
            }
        };
        ensure_note_rel_path(&folder)?;
        resolve_safe_path(&ws.root, &folder, false)?;

        let display_title = {
            let trimmed = item.title.trim();
            if trimmed.is_empty() {
                "Untitled".to_string()
            } else {
                trimmed.to_string()
            }
        };

        if item.kind == SmartInputKind::Note && folder.eq_ignore_ascii_case("Daily") {
            let daily = open_daily_note_impl(ws, None)?;
            let daily_abs = resolve_safe_path(&ws.root, &daily.rel_path, true)?;
            let mut next = daily.raw_content;
            if !next.is_empty() && !next.ends_with('\n') {
                next.push('\n');
            }
            if item.tags.is_empty() {
                next.push_str(&format!("- {display_title}\n"));
            } else {
                let tags_str = item
                    .tags
                    .iter()
                    .map(|t| format!("#{}", t.trim_start_matches('#')))
                    .collect::<Vec<_>>()
                    .join(" ");
                next.push_str(&format!("- {display_title} {tags_str}\n"));
            }
            write_and_index_note(ws, &daily.rel_path, &daily_abs, &next, false)?;
            created_paths.push(daily.rel_path);
            continue;
        }

        let (safe_stem, had_illegal) = sanitize_filename_stem(&display_title);
        let (rel_path, abs_path, collided) =
            resolve_unique_note_path(&ws.root, &folder, &safe_stem)?;

        let is_task_or_rem = matches!(item.kind, SmartInputKind::Task | SmartInputKind::Reminder);
        let include_title = (had_illegal || collided).then_some(display_title.as_str());
        let fm = build_capture_frontmatter(item, include_title, is_task_or_rem)?;
        let content = if fm.is_empty() {
            format!("# {display_title}\n")
        } else {
            fm
        };

        write_and_index_note(ws, &rel_path, &abs_path, &content, false)?;
        created_paths.push(rel_path);
    }

    Ok(SmartCaptureResult { created_paths })
}

fn is_tag_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '/')
}

fn strip_inline_tags(title: &str) -> String {
    let mut parts = Vec::new();
    for tok in title.split_whitespace() {
        if let Some(after_hash) = tok.strip_prefix('#') {
            let tag_len = after_hash
                .char_indices()
                .take_while(|(_, c)| is_tag_char(*c))
                .last()
                .map(|(idx, c)| idx + c.len_utf8())
                .unwrap_or(0);
            if tag_len > 0 {
                let remainder = &after_hash[tag_len..];
                if !remainder.is_empty() {
                    parts.push(remainder);
                }
                continue;
            }
        }
        parts.push(tok);
    }
    parts.join(" ")
}

pub fn convert_to_task_impl(
    ws: &WorkspaceState,
    source_rel_path: &str,
    line_index: usize,
    expected_hash: &str,
) -> Result<ConvertToTaskResult, AppError> {
    ensure_note_rel_path(source_rel_path)?;
    let source_abs = resolve_safe_path(&ws.root, source_rel_path, true)?;
    if source_abs.is_dir() {
        return Err(AppError::InvalidPath(format!(
            "Path is a directory, not a note: {source_rel_path}"
        )));
    }

    let disk_raw = read_note_raw(&source_abs)?;
    let disk_hash = sha256_hex(&disk_raw);
    if disk_hash != expected_hash {
        return Err(AppError::ConflictDetected {
            message: format!("Note '{source_rel_path}' was modified externally"),
            disk_hash,
            disk_content: disk_raw,
        });
    }

    let parsed = parse_note_content(source_rel_path, &disk_raw);
    let inline_task = parsed
        .tasks
        .iter()
        .find(|t| t.line_index == line_index)
        .ok_or_else(|| {
            AppError::InvalidLineTask(format!(
                "Line {line_index} in '{source_rel_path}' is not an inline task"
            ))
        })?;

    let cleaned_title = strip_inline_tags(&inline_task.title);
    let display_title = if cleaned_title.is_empty() {
        "Untitled".to_string()
    } else {
        cleaned_title
    };

    let (safe_stem, had_illegal) = sanitize_filename_stem(&display_title);
    let (task_rel_path, task_abs_path, _) =
        resolve_unique_note_path(&ws.root, "Tasks", &safe_stem)?;

    let preview = SmartInputPreview {
        kind: SmartInputKind::Task,
        title: display_title.clone(),
        due_date: inline_task.due_date.clone(),
        reminder_at: inline_task.reminder_at.clone(),
        priority: inline_task.priority,
        recurrence: None,
        tags: inline_task.tags.clone(),
        target_folder: "Tasks".to_string(),
    };
    let include_title = had_illegal.then_some(display_title.as_str());
    let task_content = build_capture_frontmatter(&preview, include_title, true)?;

    // Write and index the new task note first so the source note's wikilink resolves immediately.
    write_and_index_note(ws, &task_rel_path, &task_abs_path, &task_content, false)?;
    let task_note = read_note_impl(ws, &task_rel_path)?;

    let mut lines: Vec<String> = disk_raw.split('\n').map(str::to_string).collect();
    let target_line = lines.get(line_index).ok_or_else(|| {
        AppError::InvalidLineTask(format!(
            "Line index {line_index} out of bounds ({} lines)",
            lines.len()
        ))
    })?;
    let indent_len = target_line.len() - target_line.trim_start().len();
    let indent = &target_line[..indent_len];
    let rest = &target_line[indent_len..];
    let checkbox_prefix = if rest.starts_with("- [ ] ") {
        "- [ ] "
    } else if rest.starts_with("- [x] ") || rest.starts_with("- [X] ") {
        "- [x] "
    } else {
        return Err(AppError::InvalidLineTask(format!(
            "Line {line_index} does not start with '- [ ] ' or '- [x] '"
        )));
    };

    let link_target = rel_stem(&task_rel_path);
    lines[line_index] = format!("{indent}{checkbox_prefix}[[{link_target}]]");
    let updated_source = lines.join("\n");

    let saved_source =
        write_and_index_note(ws, source_rel_path, &source_abs, &updated_source, false)?;

    Ok(ConvertToTaskResult {
        task_note,
        updated_source_hash: saved_source.content_hash,
    })
}

#[tauri::command]
pub async fn list_folder_items(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    folder_rel_path: String,
) -> Result<Vec<TaskItem>, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || list_folder_items_impl(&ws, &folder_rel_path)).await
}

#[tauri::command]
pub async fn list_all_tasks(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<TaskItem>, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || list_all_tasks_impl(&ws)).await
}

#[tauri::command]
pub async fn toggle_inline_task(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    rel_path: String,
    line_index: usize,
    expected_hash: String,
) -> Result<ToggleTaskResult, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || toggle_inline_task_impl(&ws, &rel_path, line_index, &expected_hash)).await
}

#[tauri::command]
pub async fn update_note_properties(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    rel_path: String,
    patch: serde_json::Map<String, serde_json::Value>,
    expected_hash: String,
) -> Result<SaveNoteResult, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || update_note_properties_impl(&ws, &rel_path, &patch, &expected_hash)).await
}

#[tauri::command]
pub async fn parse_smart_input(
    window: tauri::WebviewWindow,
    text: String,
) -> Result<SmartInputPreview, AppError> {
    ensure_quick_capture_or_main_window(&window)?;
    Ok(nyatat_core::smart_input::parse_smart_input(
        &text,
        Local::now(),
    ))
}

#[tauri::command]
pub async fn smart_capture(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    items: Vec<SmartInputPreview>,
) -> Result<SmartCaptureResult, AppError> {
    ensure_quick_capture_or_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || smart_capture_impl(&ws, &items)).await
}

#[tauri::command]
pub async fn convert_to_task(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    source_rel_path: String,
    line_index: usize,
    expected_hash: String,
) -> Result<ConvertToTaskResult, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || convert_to_task_impl(&ws, &source_rel_path, line_index, &expected_hash))
        .await
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    use nyatat_core::db::IndexDb;
    use nyatat_core::fs_ops::atomic_write_lf;
    use nyatat_core::models::{Priority, SmartInputKind};

    use super::*;
    use crate::state::{canonical_workspace_root, WorkspaceState};

    static TASK_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TestTaskVault {
        root: PathBuf,
        ws: WorkspaceState,
    }

    impl TestTaskVault {
        fn new() -> Self {
            let seq = TASK_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let base = std::env::temp_dir().join(format!(
                "nyatat-task-test-{}-{}",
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

    impl Drop for TestTaskVault {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn test_smart_capture_creates_task_md_in_tasks_folder() {
        let vault = TestTaskVault::new();
        let preview = SmartInputPreview {
            kind: SmartInputKind::Task,
            title: "Bayar kos".to_string(),
            due_date: Some("2026-12-02".to_string()),
            reminder_at: None,
            priority: Some(Priority::High),
            recurrence: None,
            tags: vec!["keuangan".to_string()],
            target_folder: "Tasks".to_string(),
        };

        let result = smart_capture_impl(&vault.ws, &[preview]).unwrap();
        assert_eq!(result.created_paths, vec!["Tasks/Bayar kos.md"]);

        let file_path = vault.ws.root.join("Tasks/Bayar kos.md");
        assert!(file_path.exists());
        let content = std::fs::read_to_string(&file_path).unwrap();
        assert!(content.contains("status: To Do"));

        let tasks = vault.ws.db.list_all_tasks().unwrap();
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].rel_path, "Tasks/Bayar kos.md");
        assert_eq!(tasks[0].status, "To Do");
        assert!(!tasks[0].is_done);
        assert_eq!(tasks[0].priority, Some(Priority::High));
        assert_eq!(tasks[0].due_date.as_deref(), Some("2026-12-02"));
        assert_eq!(tasks[0].tags, vec!["keuangan"]);
    }

    #[test]
    fn test_toggle_inline_task_and_update_properties() {
        let vault = TestTaskVault::new();
        let initial = "---\ntitle: Sprint\nstatus: To Do\n---\n- [ ] Ship backend\n";
        let abs = vault.ws.root.join("Sprint.md");
        let hash = atomic_write_lf(&abs, initial).unwrap();

        let toggled = toggle_inline_task_impl(&vault.ws, "Sprint.md", 4, &hash).unwrap();
        assert!(toggled.is_done);

        let mut patch = serde_json::Map::new();
        patch.insert("status".to_string(), serde_json::json!("Done"));
        let updated =
            update_note_properties_impl(&vault.ws, "Sprint.md", &patch, &toggled.new_content_hash)
                .unwrap();
        assert_ne!(updated.content_hash, toggled.new_content_hash);

        let on_disk = std::fs::read_to_string(&abs).unwrap();
        assert!(on_disk.contains("- [x] Ship backend"));
        assert!(on_disk.contains("status: Done"));
    }

    #[test]
    fn test_smart_capture_note_and_reminder_modes() {
        let vault = TestTaskVault::new();
        let inbox_note = SmartInputPreview {
            kind: SmartInputKind::Note,
            title: "Ide arsitektur".to_string(),
            due_date: None,
            reminder_at: None,
            priority: None,
            recurrence: None,
            tags: Vec::new(),
            target_folder: "Inbox".to_string(),
        };
        let daily_note = SmartInputPreview {
            kind: SmartInputKind::Note,
            title: "Quick thought".to_string(),
            due_date: None,
            reminder_at: None,
            priority: None,
            recurrence: None,
            tags: vec!["idea".to_string()],
            target_folder: "Daily".to_string(),
        };
        let rem = SmartInputPreview {
            kind: SmartInputKind::Reminder,
            title: "Call Alex".to_string(),
            due_date: Some("2026-12-02".to_string()),
            reminder_at: Some("2026-12-02T09:00:00Z".to_string()),
            priority: None,
            recurrence: None,
            tags: Vec::new(),
            target_folder: "Tasks".to_string(),
        };

        let res = smart_capture_impl(&vault.ws, &[inbox_note, daily_note, rem]).unwrap();
        assert_eq!(res.created_paths.len(), 3);
        assert_eq!(res.created_paths[0], "Inbox/Ide arsitektur.md");
        assert!(res.created_paths[1].starts_with("Daily/"));
        assert_eq!(res.created_paths[2], "Tasks/Call Alex.md");

        let inbox_content =
            std::fs::read_to_string(vault.ws.root.join("Inbox/Ide arsitektur.md")).unwrap();
        assert!(!inbox_content.contains("---"));

        let daily_content =
            std::fs::read_to_string(vault.ws.root.join(&res.created_paths[1])).unwrap();
        assert!(daily_content.contains("- Quick thought #idea"));

        let rem_content =
            std::fs::read_to_string(vault.ws.root.join("Tasks/Call Alex.md")).unwrap();
        assert!(rem_content.contains("reminder_at:"));
    }

    #[test]
    fn test_convert_to_task_creates_task_file_and_rewrites_source_line() {
        let vault = TestTaskVault::new();
        let rel = "Daily/2026-12-07.md";
        let abs = vault.ws.root.join(rel);
        let initial = "\
# 2026-12-07
- [ ] Beli domain !high @due(2026-12-10)
  - [x] Subtask done @remind(2026-12-08T09:00:00Z) #ops
- [ ] Review: Q4?
```markdown
- [ ] Task inside code fence
```
";
        let hash0 = atomic_write_lf(&abs, initial).unwrap();
        vault
            .ws
            .db
            .upsert_page(
                rel,
                1000,
                initial.len() as i64,
                &hash0,
                &nyatat_core::parser::parse_note_content(rel, initial),
                false,
            )
            .unwrap();

        // Stale expected_hash must fail with ConflictDetected
        assert!(matches!(
            convert_to_task_impl(&vault.ws, rel, 1, "stale-hash"),
            Err(AppError::ConflictDetected { .. })
        ));

        // Non-task line and fenced code block line must fail with InvalidLineTask
        assert!(matches!(
            convert_to_task_impl(&vault.ws, rel, 0, &hash0),
            Err(AppError::InvalidLineTask(_))
        ));
        assert!(matches!(
            convert_to_task_impl(&vault.ws, rel, 5, &hash0),
            Err(AppError::InvalidLineTask(_))
        ));

        // Convert line 1 (`- [ ] Beli domain !high @due(2026-12-10)`)
        let res1 = convert_to_task_impl(&vault.ws, rel, 1, &hash0).unwrap();
        assert_eq!(res1.task_note.rel_path, "Tasks/Beli domain.md");
        assert_eq!(
            res1.task_note.frontmatter.get("status").and_then(|v| v.as_str()),
            Some("To Do")
        );
        assert_eq!(
            res1.task_note
                .frontmatter
                .get("priority")
                .and_then(|v| v.as_str()),
            Some("high")
        );
        assert_eq!(
            res1.task_note
                .frontmatter
                .get("due_date")
                .and_then(|v| v.as_str()),
            Some("2026-12-10")
        );

        let after1 = std::fs::read_to_string(&abs).unwrap();
        assert_eq!(res1.updated_source_hash, sha256_hex(&after1));
        assert!(after1.contains("\n- [ ] [[Beli domain]]\n"));

        // Backlink & wikilink resolution should resolve immediately
        assert_eq!(
            vault.ws.db.resolve_wikilink("Beli domain").unwrap().as_deref(),
            Some("Tasks/Beli domain.md")
        );
        let backlinks = vault.ws.db.get_backlinks(&res1.task_note.id).unwrap();
        assert_eq!(backlinks.len(), 1);
        assert_eq!(backlinks[0].source_rel_path, rel);

        // Convert indented completed task with @remind and #ops
        let res2 = convert_to_task_impl(&vault.ws, rel, 2, &res1.updated_source_hash).unwrap();
        assert_eq!(res2.task_note.rel_path, "Tasks/Subtask done.md");
        assert_eq!(
            res2.task_note
                .frontmatter
                .get("reminder_at")
                .and_then(|v| v.as_str()),
            Some("2026-12-08T09:00:00Z")
        );
        assert_eq!(
            res2.task_note.frontmatter.get("tags"),
            Some(&serde_json::json!(["ops"]))
        );
        let after2 = std::fs::read_to_string(&abs).unwrap();
        assert!(after2.contains("\n  - [x] [[Subtask done]]\n"));

        // Convert task with Windows-illegal chars (`Review: Q4?`)
        let res3 = convert_to_task_impl(&vault.ws, rel, 3, &res2.updated_source_hash).unwrap();
        assert_eq!(res3.task_note.rel_path, "Tasks/Review - Q4.md");
        assert_eq!(res3.task_note.title, "Review: Q4?");
        assert_eq!(
            res3.task_note.frontmatter.get("title").and_then(|v| v.as_str()),
            Some("Review: Q4?")
        );
        let after3 = std::fs::read_to_string(&abs).unwrap();
        assert!(after3.contains("\n- [ ] [[Review - Q4]]\n"));

        // Collision on existing `Tasks/Beli domain.md` must create `Tasks/Beli domain-2.md`
        let with_dup = format!("{after3}- [ ] Beli domain !low\n");
        let dup_hash = atomic_write_lf(&abs, &with_dup).unwrap();
        let dup_line_idx = with_dup.split('\n').count() - 2;
        let res4 = convert_to_task_impl(&vault.ws, rel, dup_line_idx, &dup_hash).unwrap();
        assert_eq!(res4.task_note.rel_path, "Tasks/Beli domain-2.md");
        let after4 = std::fs::read_to_string(&abs).unwrap();
        assert!(after4.contains("\n- [ ] [[Beli domain-2]]\n"));
        assert_eq!(
            vault
                .ws
                .db
                .resolve_wikilink("Beli domain-2")
                .unwrap()
                .as_deref(),
            Some("Tasks/Beli domain-2.md")
        );
    }
}
