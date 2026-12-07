use std::time::Duration;

use nyatat_core::error::AppError;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::state::{now_utc_rfc3339, AppState, WorkspaceState};

const REMINDER_POLL_INTERVAL_SECS: u64 = 30;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReminderDuePayload {
    pub title: String,
    pub rel_path: String,
    pub reminder_at: String,
}

/// Pops unfired due reminders within the grace window for `ws` at `now_utc`.
pub fn collect_due_reminders(
    ws: &WorkspaceState,
    now_utc: &str,
) -> Result<Vec<ReminderDuePayload>, AppError> {
    let due = ws.db.pop_due_reminders(now_utc)?;
    Ok(due
        .into_iter()
        .map(|(title, rel_path, reminder_at)| ReminderDuePayload {
            title,
            rel_path,
            reminder_at,
        })
        .collect())
}

/// Spawns the 30-second background tokio reminder ticker.
pub fn spawn_reminder_ticker(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(REMINDER_POLL_INTERVAL_SECS));
        loop {
            interval.tick().await;
            let Some(ws) = app.state::<AppState>().active_workspace_opt() else {
                continue;
            };
            let now_utc = now_utc_rfc3339();
            let result =
                tokio::task::spawn_blocking(move || collect_due_reminders(&ws, &now_utc)).await;

            match result {
                Ok(Ok(items)) => {
                    for item in items {
                        if let Err(err) = app
                            .notification()
                            .builder()
                            .title("Nyatat Reminder")
                            .body(&item.title)
                            .show()
                        {
                            tracing::warn!(error = %err, "Failed to show desktop reminder notification");
                        }
                        if let Err(err) = app.emit("nyatat://reminder-due", &item) {
                            tracing::warn!(error = %err, "Failed to emit nyatat://reminder-due event");
                        }
                    }
                }
                Ok(Err(err)) => {
                    tracing::warn!(error = %err, "Reminder poll failed");
                }
                Err(err) => {
                    tracing::warn!(error = %err, "Reminder poll task panicked");
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    use chrono::{Duration, SecondsFormat, Utc};
    use nyatat_core::db::IndexDb;
    use nyatat_core::fs_ops::atomic_write_lf;
    use nyatat_core::parser::parse_note_content;

    use super::*;
    use crate::state::canonical_workspace_root;

    static REM_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    #[test]
    fn test_collect_due_reminders_fires_once() {
        let seq = REM_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let base = std::env::temp_dir().join(format!(
            "nyatat-rem-test-{}-{}",
            std::process::id(),
            seq
        ));
        let vault = base.join("vault");
        let cache = base.join("cache");
        std::fs::create_dir_all(&vault).unwrap();
        let (db, _) = IndexDb::open_or_recover(&cache.join("index.db")).unwrap();
        let ws = WorkspaceState::new(
            canonical_workspace_root(&vault).unwrap(),
            Arc::new(db),
            &cache,
        );

        let now = Utc::now();
        let due_at = (now - Duration::minutes(1)).to_rfc3339_opts(SecondsFormat::Secs, true);
        let note = format!("---\ntitle: Pay Rent\nreminder_at: \"{due_at}\"\nstatus: To Do\n---\n");
        let hash = atomic_write_lf(&ws.root.join("Tasks/Pay Rent.md"), &note).unwrap();
        let parsed = parse_note_content("Tasks/Pay Rent.md", &note);
        ws.db
            .upsert_page("Tasks/Pay Rent.md", 1000, note.len() as i64, &hash, &parsed, false)
            .unwrap();

        let now_str = now.to_rfc3339_opts(SecondsFormat::Secs, true);
        let due = collect_due_reminders(&ws, &now_str).unwrap();
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].title, "Pay Rent");
        assert_eq!(due[0].rel_path, "Tasks/Pay Rent.md");
        assert!(collect_due_reminders(&ws, &now_str).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&base);
    }
}
