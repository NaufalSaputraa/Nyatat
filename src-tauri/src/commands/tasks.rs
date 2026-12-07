use chrono::Local;
use nyatat_core::error::AppError;
use nyatat_core::fs_ops::{read_note_raw, resolve_safe_path, sanitize_filename_stem, sha256_hex};
use nyatat_core::models::{
    Priority, SaveNoteResult, SmartInputKind, SmartInputPreview, TaskItem, ToggleTaskResult,
};
use nyatat_core::parser::{apply_frontmatter_patch, flip_inline_task_line};
use serde::{Deserialize, Serialize};

use crate::commands::notes::{mutate_note_properties_with_disk_check, resolve_unique_note_path};
use crate::commands::workspace::open_daily_note_impl;
use crate::state::{
    ensure_note_rel_path, run_blocking, write_and_index_note, AppState, WorkspaceState,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartCaptureResult {
    pub created_paths: Vec<String>,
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

#[tauri::command]
pub async fn list_folder_items(
    state: tauri::State<'_, AppState>,
    folder_rel_path: String,
) -> Result<Vec<TaskItem>, AppError> {
    let ws = state.active_workspace()?;
    run_blocking(move || list_folder_items_impl(&ws, &folder_rel_path)).await
}

#[tauri::command]
pub async fn list_all_tasks(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<TaskItem>, AppError> {
    let ws = state.active_workspace()?;
    run_blocking(move || list_all_tasks_impl(&ws)).await
}

#[tauri::command]
pub async fn toggle_inline_task(
    state: tauri::State<'_, AppState>,
    rel_path: String,
    line_index: usize,
    expected_hash: String,
) -> Result<ToggleTaskResult, AppError> {
    let ws = state.active_workspace()?;
    run_blocking(move || toggle_inline_task_impl(&ws, &rel_path, line_index, &expected_hash)).await
}

#[tauri::command]
pub async fn update_note_properties(
    state: tauri::State<'_, AppState>,
    rel_path: String,
    patch: serde_json::Map<String, serde_json::Value>,
    expected_hash: String,
) -> Result<SaveNoteResult, AppError> {
    let ws = state.active_workspace()?;
    run_blocking(move || update_note_properties_impl(&ws, &rel_path, &patch, &expected_hash)).await
}

#[tauri::command]
pub async fn parse_smart_input(text: String) -> Result<SmartInputPreview, AppError> {
    Ok(nyatat_core::smart_input::parse_smart_input(
        &text,
        Local::now(),
    ))
}

#[tauri::command]
pub async fn smart_capture(
    state: tauri::State<'_, AppState>,
    items: Vec<SmartInputPreview>,
) -> Result<SmartCaptureResult, AppError> {
    let ws = state.active_workspace()?;
    run_blocking(move || smart_capture_impl(&ws, &items)).await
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
            let db_path = base.join("cache").join("index.db");
            std::fs::create_dir_all(&vault_dir).unwrap();
            let (db, _) = IndexDb::open_or_recover(&db_path).unwrap();
            let canon = canonical_workspace_root(&vault_dir).unwrap();
            let ws = WorkspaceState::new(canon, Arc::new(db));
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
            tags: Vec::new(),
            target_folder: "Inbox".to_string(),
        };
        let daily_note = SmartInputPreview {
            kind: SmartInputKind::Note,
            title: "Quick thought".to_string(),
            due_date: None,
            reminder_at: None,
            priority: None,
            tags: vec!["idea".to_string()],
            target_folder: "Daily".to_string(),
        };
        let rem = SmartInputPreview {
            kind: SmartInputKind::Reminder,
            title: "Call Alex".to_string(),
            due_date: Some("2026-12-02".to_string()),
            reminder_at: Some("2026-12-02T09:00:00Z".to_string()),
            priority: None,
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
}
