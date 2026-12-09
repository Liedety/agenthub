use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, VecDeque};
use std::net::{IpAddr, Ipv4Addr, TcpListener};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::Mutex;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;
const MAX_LOG_LINES: usize = 150;

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostConfig {
    pub auto_start: bool,
    pub port: u16,
    #[serde(default = "default_true")]
    pub minimize_to_tray: bool,
}

impl Default for HostConfig {
    fn default() -> Self {
        Self {
            auto_start: false,
            port: 8000,
            minimize_to_tray: true,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct NetworkEndpoint {
    pub ip: String,
    pub label: String,
    pub url: String,
    pub mcp_url: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HostNetworkInfo {
    pub port: u16,
    pub os: String,
    pub tailscale_installed: bool,
    pub tailscale_connected: bool,
    pub tailscale_ip: Option<String>,
    pub tailscale_url: Option<String>,
    pub tailscale_mcp_url: Option<String>,
    pub tailscale_dns: Option<String>,
    pub lan_ips: Vec<NetworkEndpoint>,
    pub firewall_command: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HostServerStatus {
    pub running: bool,
    pub port: u16,
    pub local_url: String,
    pub data_dir: String,
    pub sidecar_available: bool,
    pub last_error: Option<String>,
    pub logs: Vec<String>,
}

struct HostInner {
    child: Option<Child>,
    stdin_keepalive: Option<ChildStdin>,
    port: u16,
    data_dir: String,
    logs: Arc<StdMutex<VecDeque<String>>>,
    last_error: Option<String>,
}

pub struct HostServerState {
    inner: Arc<Mutex<HostInner>>,
    sync_pid: Arc<StdMutex<Option<u32>>>,
}

impl Default for HostServerState {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(HostInner {
                child: None,
                stdin_keepalive: None,
                port: 8000,
                data_dir: String::new(),
                logs: Arc::new(StdMutex::new(VecDeque::with_capacity(MAX_LOG_LINES))),
                last_error: None,
            })),
            sync_pid: Arc::new(StdMutex::new(None)),
        }
    }
}

fn push_log_line(logs: &Arc<StdMutex<VecDeque<String>>>, app: &AppHandle, line: String) {
    if let Ok(mut buf) = logs.lock() {
        if buf.len() >= MAX_LOG_LINES {
            buf.pop_front();
        }
        buf.push_back(line.clone());
    }
    let _ = app.emit("host-server-log", serde_json::json!({ "line": line }));
}

fn snapshot_logs(logs: &Arc<StdMutex<VecDeque<String>>>) -> Vec<String> {
    logs.lock()
        .map(|b| b.iter().cloned().collect())
        .unwrap_or_default()
}

fn current_target_triple() -> &'static str {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    return "x86_64-pc-windows-msvc";
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    return "aarch64-pc-windows-msvc";
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    return "x86_64-unknown-linux-gnu";
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    return "aarch64-unknown-linux-gnu";
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    return "aarch64-apple-darwin";
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    return "x86_64-apple-darwin";
}

pub fn resolve_sidecar_path() -> Result<PathBuf, String> {
    let exe_suffix = if cfg!(windows) { ".exe" } else { "" };
    let plain_name = format!("agenthub-server{exe_suffix}");
    let triple_name = format!("agenthub-server-{}{exe_suffix}", current_target_triple());

    if let Ok(cur_exe) = std::env::current_exe() {
        if let Some(exe_dir) = cur_exe.parent() {
            let direct = exe_dir.join(&plain_name);
            if direct.is_file() {
                return Ok(direct);
            }
            let with_triple = exe_dir.join(&triple_name);
            if with_triple.is_file() {
                return Ok(with_triple);
            }
        }
    }

    if let Ok(appdir) = std::env::var("APPDIR") {
        let appdir_bin = Path::new(&appdir).join("usr").join("bin").join(&plain_name);
        if appdir_bin.is_file() {
            return Ok(appdir_bin);
        }
    }

    let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(&triple_name);
    if dev_path.is_file() {
        return Ok(dev_path);
    }

    Err(format!(
        "Built-in server binary not found (looked for {plain_name} and {triple_name})"
    ))
}

fn app_data_root(app: &AppHandle) -> PathBuf {
    app.path().app_data_dir().unwrap_or_else(|_| {
        dirs::data_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join("dev.agenthub.desktop")
    })
}

fn server_data_dir(app: &AppHandle) -> PathBuf {
    app_data_root(app).join("server-data")
}

fn config_file_path(app: &AppHandle) -> PathBuf {
    app_data_root(app).join("host_config.json")
}

fn is_tailscale_ipv4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    o[0] == 100 && (o[1] & 0b1100_0000) == 64
}

fn is_usable_ipv4(ip: Ipv4Addr) -> bool {
    if ip.is_loopback() || ip.is_link_local() || ip.is_multicast() || ip.is_unspecified() {
        return false;
    }
    let o = ip.octets();
    // Skip Clash/TUN fake-IP benchmark range 198.18.0.0/15
    if o[0] == 198 && (o[1] == 18 || o[1] == 19) {
        return false;
    }
    true
}

fn find_tailscale_bin() -> Option<PathBuf> {
    let bin_name = if cfg!(windows) {
        "tailscale.exe"
    } else {
        "tailscale"
    };
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(bin_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    #[cfg(windows)]
    {
        for candidate in [
            r"C:\Program Files\Tailscale\tailscale.exe",
            r"C:\Program Files (x86)\Tailscale\tailscale.exe",
        ] {
            let p = PathBuf::from(candidate);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    #[cfg(not(windows))]
    {
        for candidate in ["/usr/bin/tailscale", "/usr/local/bin/tailscale"] {
            let p = PathBuf::from(candidate);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn run_std_hidden(bin: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = std::process::Command::new(bin);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

fn detect_network_info_sync(port: u16) -> HostNetworkInfo {
    let ts_bin = find_tailscale_bin();
    let mut tailscale_installed = ts_bin.is_some();
    let mut tailscale_ip: Option<String> = None;
    let mut tailscale_dns: Option<String> = None;

    if let Some(ref bin) = ts_bin {
        if let Some(out) = run_std_hidden(bin, &["ip", "-4"]) {
            for line in out.lines() {
                if let Ok(ip) = line.trim().parse::<Ipv4Addr>() {
                    if is_usable_ipv4(ip) {
                        tailscale_ip = Some(ip.to_string());
                        break;
                    }
                }
            }
        }
        if tailscale_ip.is_some() {
            if let Some(json_out) = run_std_hidden(bin, &["status", "--json"]) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&json_out) {
                    if let Some(dns) = val
                        .get("Self")
                        .and_then(|s| s.get("DNSName"))
                        .and_then(|d| d.as_str())
                    {
                        let clean = dns.trim_end_matches('.').to_string();
                        if !clean.is_empty() {
                            tailscale_dns = Some(clean);
                        }
                    }
                }
            }
        }
    }

    let mut lan_set: BTreeSet<String> = BTreeSet::new();
    if let Ok(ifaces) = local_ip_address::list_afinet_netifas() {
        for (name, addr) in ifaces {
            let IpAddr::V4(v4) = addr else { continue };
            if !is_usable_ipv4(v4) {
                continue;
            }
            let lname = name.to_lowercase();
            let is_ts_iface = lname.contains("tailscale");
            if is_tailscale_ipv4(v4) || is_ts_iface {
                if tailscale_ip.is_none() && is_tailscale_ipv4(v4) {
                    tailscale_ip = Some(v4.to_string());
                    tailscale_installed = true;
                }
                continue;
            }
            let skip_virtual = ["lo", "docker", "br-", "veth", "virbr", "meta", "utun", "tun"]
                .iter()
                .any(|pref| lname.starts_with(pref));
            if skip_virtual {
                continue;
            }
            if v4.is_private() {
                lan_set.insert(v4.to_string());
            }
        }
    }

    let mut lan_ips: Vec<NetworkEndpoint> = lan_set
        .into_iter()
        .map(|ip| NetworkEndpoint {
            url: format!("http://{ip}:{port}"),
            mcp_url: format!("http://{ip}:{port}/mcp"),
            label: if ip.starts_with("192.168.") || ip.starts_with("10.") {
                "LAN".to_string()
            } else {
                "Private".to_string()
            },
            ip,
        })
        .collect();

    lan_ips.sort_by_key(|item| {
        let docker_penalty = if item.ip.starts_with("172.") { 1 } else { 0 };
        (docker_penalty, item.ip.clone())
    });

    let tailscale_connected = tailscale_ip.is_some();
    let tailscale_url = tailscale_ip.as_ref().map(|ip| format!("http://{ip}:{port}"));
    let tailscale_mcp_url = tailscale_ip
        .as_ref()
        .map(|ip| format!("http://{ip}:{port}/mcp"));

    let firewall_command = if cfg!(windows) {
        format!(
            "New-NetFirewallRule -DisplayName \"AgentHub\" -Direction Inbound -Protocol TCP -LocalPort {port} -Action Allow"
        )
    } else {
        format!("sudo ufw allow in on tailscale0 to any port {port} proto tcp")
    };

    HostNetworkInfo {
        port,
        os: std::env::consts::OS.to_string(),
        tailscale_installed,
        tailscale_connected,
        tailscale_ip,
        tailscale_url,
        tailscale_mcp_url,
        tailscale_dns,
        lan_ips,
        firewall_command,
    }
}

async fn build_status_snapshot(app: &AppHandle, state: &HostServerState) -> HostServerStatus {
    let mut inner = state.inner.lock().await;
    if let Some(child) = inner.child.as_mut() {
        match child.try_wait() {
            Ok(Some(code)) => {
                inner.child = None;
                inner.stdin_keepalive = None;
                if let Ok(mut pid_guard) = state.sync_pid.lock() {
                    *pid_guard = None;
                }
                if !code.success() && inner.last_error.is_none() {
                    inner.last_error = Some(format!("Server exited with status {code}"));
                }
            }
            Ok(None) => {}
            Err(e) => {
                inner.child = None;
                inner.stdin_keepalive = None;
                inner.last_error = Some(e.to_string());
            }
        }
    }

    let data_dir = if inner.data_dir.is_empty() {
        server_data_dir(app).display().to_string()
    } else {
        inner.data_dir.clone()
    };

    HostServerStatus {
        running: inner.child.is_some(),
        port: inner.port,
        local_url: format!("http://127.0.0.1:{}", inner.port),
        data_dir,
        sidecar_available: resolve_sidecar_path().is_ok(),
        last_error: inner.last_error.clone(),
        logs: snapshot_logs(&inner.logs),
    }
}

pub async fn stop_local_server_inner(app: &AppHandle, state: &HostServerState) -> HostServerStatus {
    let (child_opt, stdin_opt, logs_arc) = {
        let mut inner = state.inner.lock().await;
        (
            inner.child.take(),
            inner.stdin_keepalive.take(),
            inner.logs.clone(),
        )
    };
    drop(stdin_opt);

    if let Ok(mut pid_guard) = state.sync_pid.lock() {
        *pid_guard = None;
    }

    if let Some(mut child) = child_opt {
        let _ = tokio::time::timeout(Duration::from_millis(1200), child.wait()).await;
        if let Ok(None) = child.try_wait() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        push_log_line(&logs_arc, app, "[host] Built-in server stopped.".to_string());
    }

    build_status_snapshot(app, state).await
}

pub fn shutdown_sync(app: &AppHandle) {
    let Some(state) = app.try_state::<HostServerState>() else {
        return;
    };
    let pid_opt = state
        .sync_pid
        .lock()
        .ok()
        .and_then(|mut guard| guard.take());
    if let Some(pid) = pid_opt {
        #[cfg(windows)]
        {
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
        #[cfg(not(windows))]
        {
            let _ = std::process::Command::new("kill")
                .args(["-TERM", &pid.to_string()])
                .output();
        }
    }
}

pub fn is_running_sync(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<HostServerState>() else {
        return false;
    };
    state
        .sync_pid
        .lock()
        .map(|g| g.is_some())
        .unwrap_or(false)
}

pub fn should_minimize_to_tray(app: &AppHandle) -> bool {
    is_running_sync(app) && read_host_config(app).minimize_to_tray
}

fn read_host_config(app: &AppHandle) -> HostConfig {
    let path = config_file_path(app);
    if let Ok(raw) = std::fs::read_to_string(&path) {
        if let Ok(cfg) = serde_json::from_str::<HostConfig>(&raw) {
            if cfg.port >= 1024 {
                return cfg;
            }
        }
    }
    HostConfig::default()
}

#[tauri::command]
pub async fn get_host_network_info(port: Option<u16>) -> Result<HostNetworkInfo, String> {
    let p = port.unwrap_or(8000);
    tokio::task::spawn_blocking(move || detect_network_info_sync(p))
        .await
        .map_err(|e| format!("Network detection failed: {e}"))
}

#[tauri::command]
pub fn get_host_config(app: AppHandle) -> HostConfig {
    read_host_config(&app)
}

#[tauri::command]
pub fn set_host_config(
    app: AppHandle,
    auto_start: bool,
    port: u16,
    minimize_to_tray: Option<bool>,
) -> Result<HostConfig, String> {
    if port < 1024 {
        return Err("Port must be between 1024 and 65535".to_string());
    }
    let prev = read_host_config(&app);
    let cfg = HostConfig {
        auto_start,
        port,
        minimize_to_tray: minimize_to_tray.unwrap_or(prev.minimize_to_tray),
    };
    let path = config_file_path(&app);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
    }
    let body = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    std::fs::write(&path, body).map_err(|e| format!("Failed to save config: {e}"))?;
    Ok(cfg)
}

#[tauri::command]
pub async fn get_local_server_status(
    app: AppHandle,
    state: State<'_, HostServerState>,
) -> Result<HostServerStatus, String> {
    Ok(build_status_snapshot(&app, &state).await)
}

#[tauri::command]
pub async fn start_local_server(
    app: AppHandle,
    state: State<'_, HostServerState>,
    port: Option<u16>,
) -> Result<HostServerStatus, String> {
    let target_port = port.unwrap_or_else(|| get_host_config(app.clone()).port);
    if target_port < 1024 {
        return Err("Port must be between 1024 and 65535".to_string());
    }

    let current = build_status_snapshot(&app, &state).await;
    if current.running {
        if current.port == target_port {
            return Ok(current);
        }
        stop_local_server_inner(&app, &state).await;
    }

    // Probe port availability before spawning
    match TcpListener::bind(("0.0.0.0", target_port)) {
        Ok(listener) => drop(listener),
        Err(e) => {
            let msg = format!("Port {target_port} is already in use or blocked: {e}");
            state.inner.lock().await.last_error = Some(msg.clone());
            return Err(msg);
        }
    }

    let bin_path = resolve_sidecar_path()?;
    let data_dir = server_data_dir(&app);
    std::fs::create_dir_all(&data_dir).map_err(|e| format!("Failed to create data dir: {e}"))?;
    let data_dir_str = data_dir.display().to_string();

    let mut cmd = Command::new(&bin_path);
    cmd.args([
        "--host",
        "0.0.0.0",
        "--port",
        &target_port.to_string(),
        "--data-dir",
        &data_dir_str,
        "--watch-stdin",
    ])
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .kill_on_drop(true);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start built-in server: {e}"))?;

    let child_pid = child.id();
    if let Ok(mut pid_guard) = state.sync_pid.lock() {
        *pid_guard = child_pid;
    }

    let stdin_pipe = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let logs_arc = {
        let mut inner = state.inner.lock().await;
        inner.port = target_port;
        inner.data_dir = data_dir_str;
        inner.last_error = None;
        inner.stdin_keepalive = stdin_pipe;
        inner.child = Some(child);
        if let Ok(mut buf) = inner.logs.lock() {
            buf.clear();
        }
        inner.logs.clone()
    };

    push_log_line(
        &logs_arc,
        &app,
        format!("[host] Launching built-in server on 0.0.0.0:{target_port}"),
    );

    if let Some(out) = stdout {
        let app_out = app.clone();
        let logs_out = logs_arc.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(out).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                push_log_line(&logs_out, &app_out, line);
            }
        });
    }

    if let Some(err) = stderr {
        let app_err = app.clone();
        let logs_err = logs_arc.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(err).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                push_log_line(&logs_err, &app_err, line);
            }
        });
    }

    // Poll local /api/health bypassing system/VPN proxies
    let http_client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(1))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let health_url = format!("http://127.0.0.1:{target_port}/api/health");

    let mut ready = false;
    for _ in 0..60 {
        {
            let mut inner = state.inner.lock().await;
            if let Some(c) = inner.child.as_mut() {
                if let Ok(Some(status)) = c.try_wait() {
                    inner.child = None;
                    inner.stdin_keepalive = None;
                    if let Ok(mut pid_guard) = state.sync_pid.lock() {
                        *pid_guard = None;
                    }
                    let tail = snapshot_logs(&inner.logs)
                        .into_iter()
                        .rev()
                        .take(8)
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect::<Vec<_>>()
                        .join("\n");
                    let err_msg = format!(
                        "Built-in server terminated during startup ({status}).\n{tail}"
                    );
                    inner.last_error = Some(err_msg.clone());
                    return Err(err_msg);
                }
            }
        }

        if let Ok(resp) = http_client.get(&health_url).send().await {
            if resp.status().is_success() {
                ready = true;
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }

    if !ready {
        stop_local_server_inner(&app, &state).await;
        let msg = format!(
            "Built-in server did not become ready within 15s on port {target_port}"
        );
        state.inner.lock().await.last_error = Some(msg.clone());
        return Err(msg);
    }

    Ok(build_status_snapshot(&app, &state).await)
}

#[tauri::command]
pub async fn stop_local_server(
    app: AppHandle,
    state: State<'_, HostServerState>,
) -> Result<HostServerStatus, String> {
    Ok(stop_local_server_inner(&app, &state).await)
}
