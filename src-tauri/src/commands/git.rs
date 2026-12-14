use std::path::Path;
use std::process::Command;

use chrono::Local;
use nyatat_core::error::AppError;
use serde::{Deserialize, Serialize};
use tauri::{State, WebviewWindow};

use crate::state::{ensure_main_window, run_blocking, AppState, WorkspaceState};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusInfo {
    pub is_repo: bool,
    pub git_available: bool,
    pub branch: Option<String>,
    pub remote: Option<String>,
    pub changed_files: usize,
    pub ahead: usize,
    pub behind: usize,
    pub summary_lines: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitSyncResult {
    pub committed: bool,
    pub pulled: bool,
    pub pushed: bool,
    pub message: String,
}

fn run_git(cwd: &Path, args: &[&str]) -> Result<(bool, String, String), AppError> {
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(cwd);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = match cmd.output() {
        Ok(out) => out,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(AppError::IoError(
                "Git executable not found in PATH".to_string(),
            ));
        }
        Err(err) => return Err(AppError::IoError(format!("Failed to execute git: {err}"))),
    };

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Ok((output.status.success(), stdout, stderr))
}

fn ensure_nyatat_gitignore(root: &Path) -> Result<(), AppError> {
    let gitignore_path = root.join(".gitignore");
    let existing = std::fs::read_to_string(&gitignore_path).unwrap_or_default();
    let already_ignored = existing
        .lines()
        .any(|line| matches!(line.trim(), ".nyatat/" | ".nyatat"));
    if already_ignored {
        return Ok(());
    }

    let mut updated = existing;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    updated.push_str(".nyatat/\n");
    std::fs::write(&gitignore_path, updated)?;
    Ok(())
}

fn parse_ahead_behind(stdout: &str) -> (usize, usize) {
    let mut parts = stdout.split_whitespace();
    let behind = parts
        .next()
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    let ahead = parts
        .next()
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    (ahead, behind)
}

pub fn git_status_impl(ws: &WorkspaceState) -> Result<GitStatusInfo, AppError> {
    let version_check = run_git(&ws.root, &["--version"]);
    if version_check.is_err() {
        return Ok(GitStatusInfo {
            is_repo: false,
            git_available: false,
            branch: None,
            remote: None,
            changed_files: 0,
            ahead: 0,
            behind: 0,
            summary_lines: Vec::new(),
        });
    }

    let (is_inside, inside_out, _) =
        run_git(&ws.root, &["rev-parse", "--is-inside-work-tree"])?;
    if !is_inside || inside_out != "true" {
        return Ok(GitStatusInfo {
            is_repo: false,
            git_available: true,
            branch: None,
            remote: None,
            changed_files: 0,
            ahead: 0,
            behind: 0,
            summary_lines: Vec::new(),
        });
    }

    let (_, branch_out, _) = run_git(&ws.root, &["branch", "--show-current"])?;
    let branch = if branch_out.is_empty() {
        None
    } else {
        Some(branch_out)
    };

    let (has_remote, remote_out, _) = run_git(&ws.root, &["remote"])?;
    let remote = if has_remote {
        remote_out
            .lines()
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    } else {
        None
    };

    let (_, porcelain, _) = run_git(&ws.root, &["status", "--porcelain"])?;
    let summary_lines: Vec<String> = porcelain
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect();
    let changed_files = summary_lines.len();

    let (ahead, behind) = match run_git(
        &ws.root,
        &["rev-list", "--left-right", "--count", "@{upstream}...HEAD"],
    ) {
        Ok((true, counts, _)) => parse_ahead_behind(&counts),
        _ => (0, 0),
    };

    Ok(GitStatusInfo {
        is_repo: true,
        git_available: true,
        branch,
        remote,
        changed_files,
        ahead,
        behind,
        summary_lines,
    })
}

pub fn git_init_repo_impl(ws: &WorkspaceState) -> Result<GitStatusInfo, AppError> {
    let (ok, _, err) = run_git(&ws.root, &["init"])?;
    if !ok {
        return Err(AppError::IoError(format!("git init failed: {err}")));
    }
    ensure_nyatat_gitignore(&ws.root)?;
    git_status_impl(ws)
}

pub fn git_sync_impl(
    ws: &WorkspaceState,
    commit_message: Option<String>,
) -> Result<GitSyncResult, AppError> {
    let status = git_status_impl(ws)?;
    if !status.git_available {
        return Err(AppError::IoError(
            "Git executable not found in PATH".to_string(),
        ));
    }
    if !status.is_repo {
        return Err(AppError::IoError(
            "Workspace is not a Git repository yet".to_string(),
        ));
    }

    ensure_nyatat_gitignore(&ws.root)?;

    let (add_ok, _, add_err) = run_git(&ws.root, &["add", "-A"])?;
    if !add_ok {
        return Err(AppError::IoError(format!("git add failed: {add_err}")));
    }

    let (_, porcelain, _) = run_git(&ws.root, &["status", "--porcelain"])?;
    let mut committed = false;
    if !porcelain.trim().is_empty() {
        let msg = commit_message
            .map(|m| m.trim().to_string())
            .filter(|m| !m.is_empty())
            .unwrap_or_else(|| {
                format!("Nyatat sync: {}", Local::now().format("%Y-%m-%d %H:%M"))
            });

        let has_user_name = run_git(&ws.root, &["config", "user.name"])
            .map(|(ok, out, _)| ok && !out.is_empty())
            .unwrap_or(false);
        let has_user_email = run_git(&ws.root, &["config", "user.email"])
            .map(|(ok, out, _)| ok && !out.is_empty())
            .unwrap_or(false);

        let (commit_ok, _, commit_err) = if has_user_name && has_user_email {
            run_git(&ws.root, &["commit", "-m", &msg])?
        } else {
            run_git(
                &ws.root,
                &[
                    "-c",
                    "user.name=Nyatat",
                    "-c",
                    "user.email=nyatat@local",
                    "commit",
                    "-m",
                    &msg,
                ],
            )?
        };
        if !commit_ok {
            return Err(AppError::IoError(format!(
                "git commit failed: {commit_err}"
            )));
        }
        committed = true;
    }

    let mut pulled = false;
    let mut pushed = false;

    let has_upstream = run_git(
        &ws.root,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
    )
    .map(|(ok, out, _)| ok && !out.is_empty())
    .unwrap_or(false);

    if has_upstream {
        let (pull_ok, _, pull_err) =
            run_git(&ws.root, &["pull", "--rebase", "--autostash"])?;
        if !pull_ok {
            return Err(AppError::IoError(format!(
                "git pull --rebase failed (resolve conflicts manually): {pull_err}"
            )));
        }
        pulled = true;

        let (push_ok, _, push_err) = run_git(&ws.root, &["push"])?;
        if !push_ok {
            return Err(AppError::IoError(format!("git push failed: {push_err}")));
        }
        pushed = true;
    } else if let Some(remote_name) = status.remote {
        if let Some(branch_name) = status.branch {
            let (push_ok, _, push_err) =
                run_git(&ws.root, &["push", "-u", &remote_name, &branch_name])?;
            if !push_ok {
                return Err(AppError::IoError(format!("git push failed: {push_err}")));
            }
            pushed = true;
        }
    }

    let message = match (committed, pulled, pushed) {
        (true, true, true) => "Committed, pulled, and pushed to remote.".to_string(),
        (true, false, true) => "Committed and pushed to remote.".to_string(),
        (true, false, false) => "Changes committed locally (no remote configured).".to_string(),
        (false, true, true) => "Already up to date with remote.".to_string(),
        (false, false, false) => "Working tree is clean.".to_string(),
        _ => "Sync completed.".to_string(),
    };

    Ok(GitSyncResult {
        committed,
        pulled,
        pushed,
        message,
    })
}

#[tauri::command]
pub async fn git_status(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<GitStatusInfo, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || git_status_impl(&ws)).await
}

#[tauri::command]
pub async fn git_init_repo(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<GitStatusInfo, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || git_init_repo_impl(&ws)).await
}

#[tauri::command]
pub async fn git_sync(
    window: WebviewWindow,
    state: State<'_, AppState>,
    commit_message: Option<String>,
) -> Result<GitSyncResult, AppError> {
    ensure_main_window(&window)?;
    let ws = state.active_workspace()?;
    run_blocking(move || git_sync_impl(&ws, commit_message)).await
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicU64;
    use std::sync::Arc;

    use nyatat_core::db::IndexDb;

    use super::*;
    use crate::state::canonical_workspace_root;

    static GIT_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    #[test]
    fn test_git_init_status_and_sync_with_bare_remote() {
        let seq = GIT_TEST_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let base = std::env::temp_dir().join(format!(
            "nyatat-git-test-{}-{}",
            std::process::id(),
            seq
        ));
        let vault_dir = base.join("vault");
        let bare_dir = base.join("remote.git");
        let cache_dir = base.join("cache");
        std::fs::create_dir_all(&vault_dir).unwrap();
        std::fs::create_dir_all(&bare_dir).unwrap();

        let (ok_bare, _, _) = run_git(&bare_dir, &["init", "--bare"]).unwrap();
        assert!(ok_bare);

        let (db, _) = IndexDb::open_or_recover(&cache_dir.join("index.db")).unwrap();
        let ws = Arc::new(WorkspaceState::new(
            canonical_workspace_root(&vault_dir).unwrap(),
            Arc::new(db),
            &cache_dir,
        ));

        let pre = git_status_impl(&ws).unwrap();
        assert!(!pre.is_repo);

        let init_status = git_init_repo_impl(&ws).unwrap();
        assert!(init_status.is_repo);
        assert!(vault_dir.join(".gitignore").exists());

        std::fs::write(vault_dir.join("Hello.md"), "# Hello\n").unwrap();
        let (ok_remote, _, _) = run_git(
            &vault_dir,
            &["remote", "add", "origin", &bare_dir.to_string_lossy()],
        )
        .unwrap();
        assert!(ok_remote);

        let sync = git_sync_impl(&ws, Some("Initial sync".to_string())).unwrap();
        assert!(sync.committed);
        assert!(sync.pushed);

        let post = git_status_impl(&ws).unwrap();
        assert_eq!(post.changed_files, 0);
        assert_eq!(post.remote.as_deref(), Some("origin"));

        let _ = std::fs::remove_dir_all(&base);
    }
}
