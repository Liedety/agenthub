use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncWriteExt;

use crate::host_server::{stop_local_server_inner, HostServerState};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;
const GITHUB_REPO: &str = "Liedety/agenthub";
const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Serialize)]
pub struct AppVersionInfo {
    pub version: String,
    pub os: String,
    pub arch: String,
    pub install_kind: String,
    pub appimage_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub published_at: String,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub asset_size: Option<u64>,
    pub can_self_update: bool,
    pub install_kind: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateApplyResult {
    pub status: String, // "ready_to_restart" | "installer_launched" | "downloaded"
    pub saved_path: String,
    pub message: String,
}

#[derive(Debug, Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
    size: u64,
}

#[derive(Debug, Deserialize)]
struct GitHubRelease {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    html_url: String,
    published_at: Option<String>,
    assets: Vec<GitHubAsset>,
}

fn detect_install_kind() -> (&'static str, Option<String>) {
    #[cfg(windows)]
    {
        ("windows", None)
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(appimage) = std::env::var("APPIMAGE") {
            if !appimage.trim().is_empty() {
                return ("appimage", Some(appimage));
            }
        }
        ("linux_pkg", None)
    }
    #[cfg(all(not(windows), not(target_os = "linux")))]
    {
        ("other", None)
    }
}

fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split('-').next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver(current), parse_semver(latest)) {
        (Some(cur), Some(lat)) => lat > cur,
        _ => {
            let c = current.trim().trim_start_matches(['v', 'V']);
            let l = latest.trim().trim_start_matches(['v', 'V']);
            !l.is_empty() && l != c
        }
    }
}

fn select_asset<'a>(assets: &'a [GitHubAsset], install_kind: &str) -> Option<&'a GitHubAsset> {
    if cfg!(windows) {
        return assets
            .iter()
            .find(|a| a.name.ends_with("-setup.exe") || a.name.ends_with(".exe"))
            .or_else(|| assets.iter().find(|a| a.name.ends_with(".msi")));
    }

    if install_kind == "appimage" {
        return assets.iter().find(|a| a.name.ends_with(".AppImage"));
    }

    // On Debian/Ubuntu machines without APPIMAGE, prefer .deb; on Arch/others prefer .AppImage
    if std::path::Path::new("/etc/debian_version").exists() {
        return assets
            .iter()
            .find(|a| a.name.ends_with(".deb"))
            .or_else(|| assets.iter().find(|a| a.name.ends_with(".AppImage")));
    }

    assets
        .iter()
        .find(|a| a.name.ends_with(".AppImage"))
        .or_else(|| assets.iter().find(|a| a.name.ends_with(".deb")))
}

fn validate_asset_url(url: &str) -> Result<(), String> {
    let prefix_release = format!("https://github.com/{GITHUB_REPO}/releases/download/");
    let prefix_cdn = "https://objects.githubusercontent.com/";
    if url.starts_with(&prefix_release) || url.starts_with(prefix_cdn) {
        return Ok(());
    }
    Err("Refusing to download update from an untrusted URL".to_string())
}

fn sanitize_filename(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
    {
        return Err(format!("Unsafe asset filename: '{name}'"));
    }
    Ok(trimmed.to_string())
}

#[tauri::command]
pub fn get_app_version() -> AppVersionInfo {
    let (install_kind, appimage_path) = detect_install_kind();
    AppVersionInfo {
        version: CURRENT_VERSION.to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        install_kind: install_kind.to_string(),
        appimage_path,
    }
}

#[tauri::command]
pub async fn check_github_update() -> Result<UpdateCheckResult, String> {
    let (install_kind, _) = detect_install_kind();
    let api_url = format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;

    let resp = client
        .get(&api_url)
        .header("User-Agent", format!("AgentHub-Desktop/{CURRENT_VERSION}"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Failed to reach GitHub Releases: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("GitHub API returned HTTP {}", resp.status()));
    }

    let release: GitHubRelease = resp
        .json()
        .await
        .map_err(|e| format!("Invalid GitHub release payload: {e}"))?;

    let latest_version = release.tag_name.trim().trim_start_matches(['v', 'V']).to_string();
    let has_update = is_newer_version(CURRENT_VERSION, &latest_version);
    let chosen = select_asset(&release.assets, install_kind);
    let can_self_update =
        chosen.is_some() && (cfg!(windows) || install_kind == "appimage");

    Ok(UpdateCheckResult {
        current_version: CURRENT_VERSION.to_string(),
        latest_version: latest_version.clone(),
        has_update,
        release_name: release
            .name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("v{latest_version}")),
        release_notes: release.body.unwrap_or_default(),
        release_url: release.html_url,
        published_at: release.published_at.unwrap_or_default(),
        asset_name: chosen.map(|a| a.name.clone()),
        asset_url: chosen.map(|a| a.browser_download_url.clone()),
        asset_size: chosen.map(|a| a.size),
        can_self_update,
        install_kind: install_kind.to_string(),
    })
}

#[tauri::command]
pub async fn download_and_apply_update(
    app: AppHandle,
    host_state: State<'_, HostServerState>,
    asset_url: String,
    asset_name: String,
) -> Result<UpdateApplyResult, String> {
    validate_asset_url(&asset_url)?;
    let clean_name = sanitize_filename(&asset_name)?;
    let (install_kind, appimage_path) = detect_install_kind();

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let resp = client
        .get(&asset_url)
        .header("User-Agent", format!("AgentHub-Desktop/{CURRENT_VERSION}"))
        .send()
        .await
        .map_err(|e| format!("Failed to download update: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Download failed with HTTP {}", resp.status()));
    }

    let total = resp.content_length().unwrap_or(0);

    // Determine download target path before streaming
    let (tmp_path, final_path): (PathBuf, PathBuf) = if install_kind == "appimage" {
        let target = PathBuf::from(appimage_path.ok_or("Missing APPIMAGE path")?);
        let parent = target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| std::path::Path::new("."));
        let tmp = parent.join(format!(".{clean_name}.update.tmp"));
        (tmp, target)
    } else if cfg!(windows) {
        let target = std::env::temp_dir().join(&clean_name);
        let tmp = std::env::temp_dir().join(format!("{clean_name}.part"));
        (tmp, target)
    } else {
        let dir = dirs::download_dir().unwrap_or_else(std::env::temp_dir);
        std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create folder: {e}"))?;
        let target = dir.join(&clean_name);
        let tmp = dir.join(format!(".{clean_name}.part"));
        (tmp, target)
    };

    let mut file = tokio::fs::File::create(&tmp_path)
        .await
        .map_err(|e| format!("Failed to create temporary update file: {e}"))?;

    let mut downloaded: u64 = 0;
    let mut last_emitted_pct: i64 = -1;
    let mut stream = resp.bytes_stream();

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("Stream read failed: {e}"))?;
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Failed writing update file: {e}"))?;
        downloaded += chunk.len() as u64;

        let pct = if total > 0 {
            ((downloaded as f64 / total as f64) * 100.0).floor() as i64
        } else {
            -1
        };
        if pct != last_emitted_pct || downloaded == total {
            last_emitted_pct = pct;
            let _ = app.emit(
                "update-progress",
                serde_json::json!({
                    "downloaded": downloaded,
                    "total": total,
                    "percent": pct.max(0).min(100),
                }),
            );
        }
    }

    file.flush()
        .await
        .map_err(|e| format!("Failed to flush update file: {e}"))?;
    drop(file);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if install_kind == "appimage" || clean_name.ends_with(".AppImage") {
            let perms = std::fs::Permissions::from_mode(0o755);
            std::fs::set_permissions(&tmp_path, perms)
                .map_err(|e| format!("chmod failed: {e}"))?;
        }
    }

    if cfg!(windows) && final_path.exists() {
        let _ = std::fs::remove_file(&final_path);
    }

    std::fs::rename(&tmp_path, &final_path).map_err(|e| {
        format!(
            "Failed replacing file '{}' -> '{}': {e}",
            tmp_path.display(),
            final_path.display()
        )
    })?;

    if install_kind == "appimage" {
        return Ok(UpdateApplyResult {
            status: "ready_to_restart".to_string(),
            saved_path: final_path.display().to_string(),
            message: "AppImage replaced cleanly. Click Restart to launch the new version."
                .to_string(),
        });
    }

    #[cfg(windows)]
    {
        // Stop embedded sidecar first so NSIS/MSI does not hit locked files
        stop_local_server_inner(&app, &host_state).await;

        if clean_name.ends_with(".msi") {
            std::process::Command::new("msiexec")
                .args(["/i", &final_path.display().to_string()])
                .spawn()
                .map_err(|e| format!("Failed to launch MSI installer: {e}"))?;
        } else {
            std::process::Command::new(&final_path)
                .spawn()
                .map_err(|e| format!("Failed to launch setup installer: {e}"))?;
        }

        let app_exit = app.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(700)).await;
            app_exit.exit(0);
        });

        return Ok(UpdateApplyResult {
            status: "installer_launched".to_string(),
            saved_path: final_path.display().to_string(),
            message: "Installer started. Closing AgentHub to complete update...".to_string(),
        });
    }

    #[cfg(not(windows))]
    {
        let _ = host_state;
        Ok(UpdateApplyResult {
            status: "downloaded".to_string(),
            saved_path: final_path.display().to_string(),
            message: format!("Downloaded update to {}", final_path.display()),
        })
    }
}

#[tauri::command]
pub async fn restart_updated_app(
    app: AppHandle,
    host_state: State<'_, HostServerState>,
) -> Result<(), String> {
    stop_local_server_inner(&app, &host_state).await;

    let launch_target: PathBuf = if let Ok(appimage) = std::env::var("APPIMAGE") {
        if !appimage.trim().is_empty() {
            PathBuf::from(appimage)
        } else {
            std::env::current_exe().map_err(|e| e.to_string())?
        }
    } else {
        std::env::current_exe().map_err(|e| e.to_string())?
    };

    std::process::Command::new(&launch_target)
        .spawn()
        .map_err(|e| format!("Failed to relaunch '{}': {e}", launch_target.display()))?;

    app.exit(0);
    Ok(())
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://github.com/")
        || trimmed.starts_with("https://tailscale.com/"))
    {
        return Err("Unsupported external URL domain".to_string());
    }

    #[cfg(windows)]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", trimmed])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }
    Ok(())
}
