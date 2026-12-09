import { useEffect, useState } from "react";
import { Play, RefreshCw, Server, Square, Terminal } from "lucide-react";
import { useI18n } from "../i18n";
import {
  getHostConfig,
  getHostNetworkInfo,
  getLocalServerStatus,
  type HostNetworkInfo,
  type HostServerStatus,
  isTauri,
  setHostConfig,
  startLocalServer,
  stopLocalServer,
  tauriListen,
} from "../lib/platform";
import { CopyButton } from "./CopyButton";

interface Props {
  compact?: boolean;
  onServerStarted?: (localUrl: string) => void;
  onStatusChanged?: (status: HostServerStatus) => void;
}

export function HostServerPanel({ compact = false, onServerStarted, onStatusChanged }: Props) {
  const { t } = useI18n();
  const tauriMode = isTauri();

  const [status, setStatus] = useState<HostServerStatus | null>(null);
  const [netInfo, setNetInfo] = useState<HostNetworkInfo | null>(null);
  const [portInput, setPortInput] = useState("8000");
  const [autoStart, setAutoStart] = useState(false);
  const [minimizeToTray, setMinimizeToTray] = useState(true);
  const [logs, setLogs] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const loadAll = async (preferredPort?: number) => {
    if (!tauriMode) return;
    try {
      const [st, cfg] = await Promise.all([getLocalServerStatus(), getHostConfig()]);
      const effectivePort = preferredPort || (st.running ? st.port : cfg.port) || 8000;
      setStatus(st);
      setLogs(st.logs || []);
      setAutoStart(cfg.auto_start);
      setMinimizeToTray(cfg.minimize_to_tray !== false);
      setPortInput(String(effectivePort));
      if (st.last_error) {
        setError(st.last_error);
      }
      const net = await getHostNetworkInfo(effectivePort);
      setNetInfo(net);
      onStatusChanged?.(st);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to inspect host server");
    }
  };

  useEffect(() => {
    void loadAll();
    let unlisten: (() => void) | undefined;
    if (tauriMode) {
      void tauriListen<{ line: string }>("host-server-log", (payload) => {
        if (payload?.line) {
          setLogs((prev) => [...prev.slice(-149), payload.line]);
        }
      }).then((fn) => {
        unlisten = fn;
      });
    }
    return () => {
      unlisten?.();
    };
  }, [tauriMode]);

  if (!tauriMode) {
    return (
      <div className="border border-[#262A33] bg-[#121418] p-4 space-y-2">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
          <Server className="h-3.5 w-3.5" strokeWidth={1.5} />
          {t.host.title}
        </div>
        <div className="border border-[#262A33] bg-[#0C0D10] p-3 text-xs text-[#9A9FA8]">
          {t.host.webPromo}
        </div>
      </div>
    );
  }

  const parsedPort = Math.min(65535, Math.max(1024, Number(portInput) || 8000));

  const handleRefreshNetwork = async () => {
    try {
      const net = await getHostNetworkInfo(status?.running ? status.port : parsedPort);
      setNetInfo(net);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Network check failed");
    }
  };

  const handleToggleAutoStart = async (checked: boolean) => {
    setAutoStart(checked);
    try {
      await setHostConfig(checked, parsedPort, minimizeToTray);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed saving host config");
    }
  };

  const handleToggleMinimizeToTray = async (checked: boolean) => {
    setMinimizeToTray(checked);
    try {
      await setHostConfig(autoStart, parsedPort, checked);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed saving host config");
    }
  };

  const handleStart = async () => {
    setError("");
    setBusy(true);
    try {
      await setHostConfig(autoStart, parsedPort, minimizeToTray);
      const next = await startLocalServer(parsedPort);
      setStatus(next);
      setLogs(next.logs || []);
      const net = await getHostNetworkInfo(next.port);
      setNetInfo(net);
      onStatusChanged?.(next);
      onServerStarted?.(next.local_url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to start server");
      await loadAll(parsedPort);
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setError("");
    setBusy(true);
    try {
      const next = await stopLocalServer();
      setStatus(next);
      setLogs(next.logs || []);
      onStatusChanged?.(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to stop server");
    } finally {
      setBusy(false);
    }
  };

  const isRunning = Boolean(status?.running);
  const sidecarMissing = status !== null && !status.sidecar_available;

  return (
    <div
      className={
        compact
          ? "border border-[#262A33] bg-[#0C0D10] p-3 space-y-3"
          : "border border-[#262A33] bg-[#121418] p-4 space-y-3"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Server className="h-3.5 w-3.5 text-[#EDEDEF]" strokeWidth={1.5} />
          <span className="text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            {t.host.title}
          </span>
        </div>
        <div className="flex items-center gap-1.5 font-mono text-[11px]">
          <span
            className="h-2 w-2 rounded-full"
            style={{ backgroundColor: isRunning ? "#3D9970" : "#656B76" }}
          />
          <span className={isRunning ? "text-[#3D9970]" : "text-[#9A9FA8]"}>
            {isRunning ? `${t.host.statusRunning}:${status?.port}` : t.host.statusStopped}
          </span>
        </div>
      </div>

      {!compact && <p className="text-xs leading-relaxed text-[#9A9FA8]">{t.host.subtitle}</p>}

      {sidecarMissing && (
        <div className="border border-[#B8862D] bg-[#0C0D10] px-3 py-2 text-xs text-[#B8862D]">
          {t.host.sidecarMissing}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-2">
        <div className="w-24">
          <label className="mb-1 block text-[11px] text-[#9A9FA8]">{t.host.portLabel}</label>
          <input
            type="number"
            min={1024}
            max={65535}
            disabled={isRunning || busy}
            value={portInput}
            onChange={(e) => setPortInput(e.target.value)}
            className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF] disabled:opacity-60"
          />
        </div>

        {!isRunning ? (
          <button
            type="button"
            disabled={busy || sidecarMissing}
            onClick={() => void handleStart()}
            className="inline-flex items-center gap-1.5 bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] disabled:opacity-50 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" strokeWidth={1.5} />
            {busy ? t.host.startingBtn : t.host.startBtn}
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleStop()}
            className="inline-flex items-center gap-1.5 border border-[#B84A4A] bg-[#191C22] px-3 py-1.5 text-xs font-semibold text-[#EDEDEF] hover:bg-[#262A33] disabled:opacity-50 cursor-pointer"
          >
            <Square className="h-3.5 w-3.5 text-[#B84A4A]" strokeWidth={1.5} />
            {busy ? t.host.stoppingBtn : t.host.stopBtn}
          </button>
        )}

        <button
          type="button"
          onClick={() => void handleRefreshNetwork()}
          className="inline-flex items-center gap-1.5 border border-[#262A33] bg-[#191C22] px-2.5 py-1.5 text-xs text-[#9A9FA8] hover:border-[#3A404D] hover:text-[#EDEDEF] cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
          {t.host.refreshNet}
        </button>
      </div>

      {!compact && (
        <div className="space-y-1.5">
          <label className="flex items-center gap-2 text-xs text-[#EDEDEF] cursor-pointer">
            <input
              type="checkbox"
              checked={autoStart}
              onChange={(e) => void handleToggleAutoStart(e.target.checked)}
            />
            <span>{t.host.autoStartLabel}</span>
          </label>
          <label className="flex items-center gap-2 text-xs text-[#9A9FA8] cursor-pointer">
            <input
              type="checkbox"
              checked={minimizeToTray}
              onChange={(e) => void handleToggleMinimizeToTray(e.target.checked)}
            />
            <span>{t.host.minimizeToTray}</span>
          </label>
        </div>
      )}

      {error && (
        <div className="border border-[#B84A4A] bg-[#191C22] px-3 py-2 font-mono text-[11px] whitespace-pre-wrap text-[#B84A4A]">
          {error}
        </div>
      )}

      {/* Tailscale network status & copyable URL */}
      {netInfo && (
        <div className="space-y-2 border-t border-[#262A33] pt-2.5">
          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-[#9A9FA8]">
              <span>{t.host.tailscaleLabel}</span>
              <span
                className={`font-mono ${
                  netInfo.tailscale_connected
                    ? "text-[#3D9970]"
                    : netInfo.tailscale_installed
                    ? "text-[#B8862D]"
                    : "text-[#656B76]"
                }`}
              >
                {netInfo.tailscale_connected
                  ? t.host.tailscaleConnected
                  : netInfo.tailscale_installed
                  ? t.host.tailscaleNotConnected
                  : t.host.tailscaleNotInstalled}
              </span>
            </div>

            {netInfo.tailscale_url ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between border border-[#262A33] bg-[#121418] px-2.5 py-1.5">
                  <span className="font-mono text-xs text-[#EDEDEF]">{netInfo.tailscale_url}</span>
                  <CopyButton text={netInfo.tailscale_url} />
                </div>
                {!compact && netInfo.tailscale_dns && (
                  <div className="font-mono text-[11px] text-[#656B76]">
                    MagicDNS: http://{netInfo.tailscale_dns}:{netInfo.port}
                  </div>
                )}
                {!compact && (
                  <div className="text-[11px] text-[#656B76]">{t.host.tailscaleShareHint}</div>
                )}
              </div>
            ) : (
              <div className="border border-[#B8862D] bg-[#121418] px-2.5 py-2 text-[11px] text-[#9A9FA8]">
                {t.host.tailscaleInstallHint}
              </div>
            )}
          </div>

          {/* LAN IPs */}
          <div>
            <div className="mb-1 text-[11px] text-[#9A9FA8]">{t.host.lanLabel}</div>
            {netInfo.lan_ips.length > 0 ? (
              <div className="space-y-1">
                {netInfo.lan_ips.slice(0, compact ? 1 : 4).map((ep) => (
                  <div
                    key={ep.ip}
                    className="flex items-center justify-between border border-[#262A33] bg-[#121418] px-2.5 py-1.5"
                  >
                    <span className="font-mono text-xs text-[#EDEDEF]">
                      <span className="text-[#656B76]">{ep.label}: </span>
                      {ep.url}
                    </span>
                    <CopyButton text={ep.url} />
                  </div>
                ))}
              </div>
            ) : (
              <div className="font-mono text-[11px] text-[#656B76]">{t.host.noLan}</div>
            )}
          </div>

          {/* Firewall helper */}
          <div>
            <div className="mb-1 text-[11px] text-[#9A9FA8]">{t.host.firewallLabel}</div>
            <div className="flex items-center justify-between gap-2 border border-[#262A33] bg-[#121418] px-2.5 py-1.5">
              <code className="overflow-x-auto font-mono text-[11px] text-[#9A9FA8]">
                {netInfo.firewall_command}
              </code>
              <CopyButton text={netInfo.firewall_command} />
            </div>
          </div>
        </div>
      )}

      {!compact && status && (
        <div className="space-y-2 border-t border-[#262A33] pt-2.5">
          <div className="text-[11px] text-[#656B76]">
            {t.host.dataDirLabel}: <span className="font-mono text-[#9A9FA8]">{status.data_dir}</span>
          </div>
          <button
            type="button"
            onClick={() => setShowLogs((prev) => !prev)}
            className="inline-flex items-center gap-1.5 border border-[#262A33] bg-[#191C22] px-2.5 py-1 text-[11px] text-[#9A9FA8] hover:text-[#EDEDEF] cursor-pointer"
          >
            <Terminal className="h-3 w-3" strokeWidth={1.5} />
            {showLogs ? t.host.hideLogs : t.host.showLogs} ({logs.length})
          </button>
          {showLogs && (
            <pre className="max-h-44 overflow-auto border border-[#262A33] bg-[#0C0D10] p-2.5 font-mono text-[11px] text-[#9A9FA8]">
              {logs.length > 0 ? logs.join("\n") : "(no output yet)"}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
