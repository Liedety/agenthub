use std::path::{Path, PathBuf};
use tokio::process::Command;

fn validate_branch_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.starts_with('-')
        || name.contains("..")
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.'))
    {
        return Err(format!("Unsafe git branch name: '{name}'"));
    }
    Ok(())
}

#[tauri::command]
pub async fn check_git_repo(repo_path: String) -> Result<String, String> {
    let out = Command::new("git")
        .args(["-C", &repo_path, "rev-parse", "--abbrev-ref", "HEAD"])
        .output()
        .await
        .map_err(|e| format!("Failed to invoke git: {e}"))?;

    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

#[tauri::command]
pub async fn prepare_task_worktree(
    repo_path: String,
    branch: String,
    base_branch: String,
    task_id: i64,
) -> Result<String, String> {
    validate_branch_name(&branch)?;
    validate_branch_name(&base_branch)?;

    let repo = Path::new(&repo_path);
    if !repo.is_dir() {
        return Err(format!("Repository directory does not exist: '{repo_path}'"));
    }

    let parent = repo.parent().unwrap_or(repo);
    let wt_root: PathBuf = parent.join("agenthub-worktrees");
    std::fs::create_dir_all(&wt_root).map_err(|e| format!("mkdir failed: {e}"))?;

    let wt_dir = wt_root.join(format!("task-{task_id}"));
    if wt_dir.exists() {
        return Ok(wt_dir.to_string_lossy().to_string());
    }

    let wt_str = wt_dir.to_string_lossy().to_string();
    // Try creating new branch from base_branch first
    let out = Command::new("git")
        .args([
            "-C",
            &repo_path,
            "worktree",
            "add",
            "-b",
            &branch,
            &wt_str,
            &base_branch,
        ])
        .output()
        .await
        .map_err(|e| format!("Failed to invoke git worktree: {e}"))?;

    if out.status.success() {
        return Ok(wt_str);
    }

    // If branch already exists, attach existing branch to worktree
    let out_existing = Command::new("git")
        .args(["-C", &repo_path, "worktree", "add", &wt_str, &branch])
        .output()
        .await
        .map_err(|e| format!("Failed to invoke git worktree: {e}"))?;

    if out_existing.status.success() {
        return Ok(wt_str);
    }

    Err(String::from_utf8_lossy(&out_existing.stderr)
        .trim()
        .to_string())
}
