use std::path::{Path, PathBuf};
use tauri_plugin_dialog::DialogExt;
use tokio::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

fn git_command() -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new("git");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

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

fn validate_remote_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed.chars().any(char::is_whitespace)
        || !(trimmed.starts_with("https://")
            || trimmed.starts_with("http://")
            || trimmed.starts_with("ssh://")
            || trimmed.starts_with("git@"))
    {
        return Err(
            "Invalid git remote URL (expected https://, http://, ssh://, or git@)".to_string(),
        );
    }
    Ok(trimmed.to_string())
}

fn sanitize_folder_name(raw: &str) -> Result<String, String> {
    let clean = raw.trim();
    if clean.is_empty()
        || clean == "."
        || clean == ".."
        || clean.contains('/')
        || clean.contains('\\')
        || clean.starts_with('-')
        || !clean
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(format!("Unsafe target folder name: '{raw}'"));
    }
    Ok(clean.to_string())
}

#[tauri::command]
pub async fn check_git_repo(repo_path: String) -> Result<String, String> {
    let out = git_command()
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
    let out = git_command()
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
    let out_existing = git_command()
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

#[tauri::command]
pub async fn clone_git_repo(
    remote_url: String,
    parent_dir: String,
    folder_name: String,
) -> Result<String, String> {
    let clean_url = validate_remote_url(&remote_url)?;
    let clean_parent = parent_dir.trim();
    if clean_parent.is_empty() || clean_parent.starts_with('-') {
        return Err("Invalid parent directory".to_string());
    }
    let parent_path = Path::new(clean_parent);
    if !parent_path.is_dir() {
        return Err(format!("Parent directory does not exist: '{clean_parent}'"));
    }
    let clean_folder = sanitize_folder_name(&folder_name)?;
    let target = parent_path.join(&clean_folder);
    if target.exists() {
        return Err(format!("Target folder already exists: {}", target.display()));
    }

    let target_str = target.to_string_lossy().to_string();
    let out = git_command()
        .args(["clone", "--", &clean_url, &target_str])
        .output()
        .await
        .map_err(|e| format!("Failed to invoke git clone: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        return Err(if !stderr.is_empty() { stderr } else { stdout });
    }

    Ok(target_str)
}

#[tauri::command]
pub async fn pick_folder(
    app: tauri::AppHandle,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    let mut builder = app.dialog().file();
    if let Some(ref raw) = default_path {
        let clean = raw.trim();
        if !clean.is_empty() {
            let p = Path::new(clean);
            if p.is_dir() {
                builder = builder.set_directory(p);
            }
        }
    }

    let (tx, rx) = tokio::sync::oneshot::channel();
    builder.pick_folder(move |fp| {
        let _ = tx.send(fp.map(|p| p.to_string()));
    });
    rx.await
        .map_err(|_| "Folder picker closed unexpectedly".to_string())
}

#[tauri::command]
pub fn open_local_folder(path: String) -> Result<(), String> {
    let target = Path::new(path.trim());
    if !target.is_dir() {
        return Err(format!("Folder does not exist: '{path}'"));
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(target)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {e}"))?;
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {e}"))?;
    }
    Ok(())
}
