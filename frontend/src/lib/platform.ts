export const APP_VERSION = "0.2.2";

export interface NetworkEndpoint {
  ip: string;
  label: string;
  url: string;
  mcp_url: string;
}

export interface HostNetworkInfo {
  port: number;
  os: string;
  tailscale_installed: boolean;
  tailscale_connected: boolean;
  tailscale_ip: string | null;
  tailscale_url: string | null;
  tailscale_mcp_url: string | null;
  tailscale_dns: string | null;
  lan_ips: NetworkEndpoint[];
  firewall_command: string;
}

export interface HostServerStatus {
  running: boolean;
  port: number;
  local_url: string;
  data_dir: string;
  sidecar_available: boolean;
  last_error: string | null;
  logs: string[];
}

export interface HostConfig {
  auto_start: boolean;
  port: number;
  minimize_to_tray: boolean;
}

export interface AppVersionInfo {
  version: string;
  os: string;
  arch: string;
  install_kind: string;
  appimage_path: string | null;
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_name: string;
  release_notes: string;
  release_url: string;
  published_at: string;
  asset_name: string | null;
  asset_url: string | null;
  asset_size: number | null;
  can_self_update: boolean;
  install_kind: string;
}

export interface UpdateProgress {
  downloaded: number;
  total: number;
  percent: number;
}

export interface UpdateApplyResult {
  status: "ready_to_restart" | "installer_launched" | "downloaded";
  saved_path: string;
  message: string;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for HTTP LAN origins
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    throw new Error("Tauri runtime is not available in browser mode");
  }
  const internals = (window as unknown as {
    __TAURI_INTERNALS__: { invoke: (c: string, a?: Record<string, unknown>) => Promise<T> };
  }).__TAURI_INTERNALS__;
  return internals.invoke(cmd, args);
}

export async function tauriListen<T>(
  eventName: string,
  handler: (payload: T) => void
): Promise<() => void> {
  if (!isTauri()) {
    return () => {};
  }
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(eventName, (event) => handler(event.payload));
}

export async function sendDesktopNotification(title: string, body: string): Promise<void> {
  if (isTauri()) {
    try {
      await tauriInvoke("send_os_notification", { title, body });
      return;
    } catch {
      // Fallback
    }
  }
  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    new Notification(title, { body });
  }
}

export function getHostNetworkInfo(port?: number): Promise<HostNetworkInfo> {
  return tauriInvoke("get_host_network_info", port ? { port } : undefined);
}

export function getHostConfig(): Promise<HostConfig> {
  return tauriInvoke("get_host_config");
}

export function setHostConfig(
  autoStart: boolean,
  port: number,
  minimizeToTray?: boolean
): Promise<HostConfig> {
  return tauriInvoke("set_host_config", {
    autoStart,
    port,
    ...(typeof minimizeToTray === "boolean" ? { minimizeToTray } : {}),
  });
}

export function pickFolder(defaultPath?: string): Promise<string | null> {
  return tauriInvoke("pick_folder", defaultPath ? { defaultPath } : undefined);
}

export function cloneGitRepo(
  remoteUrl: string,
  parentDir: string,
  folderName: string
): Promise<string> {
  return tauriInvoke("clone_git_repo", { remoteUrl, parentDir, folderName });
}

export function openLocalFolder(path: string): Promise<void> {
  return tauriInvoke("open_local_folder", { path });
}

export function formatRelativeTime(iso: string | null | undefined, lang: "en" | "ru"): string {
  if (!iso) return lang === "ru" ? "ещё не в сети" : "never";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (sec < 45) return lang === "ru" ? "только что" : "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return lang === "ru" ? `${min} мин назад` : `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return lang === "ru" ? `${hr} ч назад` : `${hr}h ago`;
  const days = Math.floor(hr / 24);
  return lang === "ru" ? `${days} дн назад` : `${days}d ago`;
}

export function getLocalServerStatus(): Promise<HostServerStatus> {
  return tauriInvoke("get_local_server_status");
}

export function startLocalServer(port?: number): Promise<HostServerStatus> {
  return tauriInvoke("start_local_server", port ? { port } : undefined);
}

export function stopLocalServer(): Promise<HostServerStatus> {
  return tauriInvoke("stop_local_server");
}

export function getAppVersion(): Promise<AppVersionInfo> {
  return tauriInvoke("get_app_version");
}

export function checkGitHubUpdateDesktop(): Promise<UpdateCheckResult> {
  return tauriInvoke("check_github_update");
}

export function downloadAndApplyUpdate(
  assetUrl: string,
  assetName: string
): Promise<UpdateApplyResult> {
  return tauriInvoke("download_and_apply_update", { assetUrl, assetName });
}

export function restartUpdatedApp(): Promise<void> {
  return tauriInvoke("restart_updated_app");
}

export function openExternalUrl(url: string): Promise<void> {
  if (isTauri()) {
    return tauriInvoke("open_external_url", { url });
  }
  window.open(url, "_blank", "noopener,noreferrer");
  return Promise.resolve();
}

function parseSemverTuple(raw: string): [number, number, number] | null {
  const clean = raw.trim().replace(/^[vV]/, "").split("-")[0];
  const parts = clean.split(".");
  if (parts.length < 2) return null;
  const nums = [Number(parts[0]), Number(parts[1] ?? "0"), Number(parts[2] ?? "0")];
  if (nums.some((n) => Number.isNaN(n))) return null;
  return [nums[0], nums[1], nums[2]];
}

export function isNewerSemver(current: string, latest: string): boolean {
  const a = parseSemverTuple(current);
  const b = parseSemverTuple(latest);
  if (!a || !b) return latest.replace(/^[vV]/, "") !== current.replace(/^[vV]/, "");
  for (let i = 0; i < 3; i += 1) {
    if (b[i] !== a[i]) return b[i] > a[i];
  }
  return false;
}

export async function checkGitHubUpdate(): Promise<UpdateCheckResult> {
  if (isTauri()) {
    return checkGitHubUpdateDesktop();
  }
  const resp = await fetch("https://api.github.com/repos/Liedety/agenthub/releases/latest", {
    headers: { Accept: "application/vnd.github+json" },
  });
  if (!resp.ok) {
    throw new Error(`GitHub API HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    tag_name: string;
    name?: string;
    body?: string;
    html_url: string;
    published_at?: string;
    assets?: Array<{ name: string; browser_download_url: string; size: number }>;
  };
  const latestVersion = (data.tag_name || "").replace(/^[vV]/, "");
  return {
    current_version: APP_VERSION,
    latest_version: latestVersion,
    has_update: isNewerSemver(APP_VERSION, latestVersion),
    release_name: data.name || `v${latestVersion}`,
    release_notes: data.body || "",
    release_url: data.html_url,
    published_at: data.published_at || "",
    asset_name: data.assets?.[0]?.name || null,
    asset_url: data.assets?.[0]?.browser_download_url || null,
    asset_size: data.assets?.[0]?.size || null,
    can_self_update: false,
    install_kind: "web",
  };
}
