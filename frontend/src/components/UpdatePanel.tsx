import { useEffect, useState } from "react";
import { ArrowUpCircle, Download, ExternalLink, RefreshCw, RotateCcw } from "lucide-react";
import { useI18n } from "../i18n";
import {
  APP_VERSION,
  type AppVersionInfo,
  checkGitHubUpdate,
  downloadAndApplyUpdate,
  getAppVersion,
  isTauri,
  openExternalUrl,
  restartUpdatedApp,
  tauriListen,
  type UpdateApplyResult,
  type UpdateCheckResult,
  type UpdateProgress,
} from "../lib/platform";

interface Props {
  initialCheck?: UpdateCheckResult | null;
  onUpdateChecked?: (res: UpdateCheckResult) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 MB";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function UpdatePanel({ initialCheck = null, onUpdateChecked }: Props) {
  const { t } = useI18n();
  const tauriMode = isTauri();

  const [verInfo, setVerInfo] = useState<AppVersionInfo | null>(null);
  const [checkResult, setCheckResult] = useState<UpdateCheckResult | null>(initialCheck);
  const [checking, setChecking] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [applyResult, setApplyResult] = useState<UpdateApplyResult | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (initialCheck) {
      setCheckResult(initialCheck);
    }
  }, [initialCheck]);

  useEffect(() => {
    if (tauriMode) {
      void getAppVersion()
        .then(setVerInfo)
        .catch(() => {});
    }
    let unlisten: (() => void) | undefined;
    if (tauriMode) {
      void tauriListen<UpdateProgress>("update-progress", (p) => {
        setProgress(p);
      }).then((fn) => {
        unlisten = fn;
      });
    }
    return () => {
      unlisten?.();
    };
  }, [tauriMode]);

  const handleCheck = async () => {
    setError("");
    setChecking(true);
    try {
      const res = await checkGitHubUpdate();
      setCheckResult(res);
      onUpdateChecked?.(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to check GitHub Releases");
    } finally {
      setChecking(false);
    }
  };

  const handleDownload = async () => {
    if (!checkResult?.asset_url || !checkResult.asset_name) return;
    setError("");
    setDownloading(true);
    setProgress({ downloaded: 0, total: checkResult.asset_size || 0, percent: 0 });
    try {
      const res = await downloadAndApplyUpdate(checkResult.asset_url, checkResult.asset_name);
      setApplyResult(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to download update");
    } finally {
      setDownloading(false);
    }
  };

  const handleRestart = async () => {
    try {
      await restartUpdatedApp();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to restart application");
    }
  };

  const currentVersion = verInfo?.version || APP_VERSION;
  const platformLabel = tauriMode
    ? `${verInfo?.os || "desktop"} (${verInfo?.install_kind || "app"})`
    : "web";

  return (
    <div className="border border-[#262A33] bg-[#121418] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
          <ArrowUpCircle className="h-3.5 w-3.5" strokeWidth={1.5} />
          {t.updater.title}
        </div>
        <div className="font-mono text-[11px] text-[#9A9FA8]">
          v{currentVersion} / {platformLabel}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={checking || downloading}
          onClick={() => void handleCheck()}
          className="inline-flex items-center gap-1.5 border border-[#262A33] bg-[#191C22] px-3 py-1.5 text-xs text-[#EDEDEF] hover:border-[#3A404D] disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
          {checking ? t.updater.checkingBtn : t.updater.checkBtn}
        </button>

        {checkResult && !checkResult.has_update && (
          <span className="font-mono text-xs text-[#3D9970]">
            {t.updater.upToDate} (v{checkResult.latest_version})
          </span>
        )}
      </div>

      {error && (
        <div className="border border-[#B84A4A] bg-[#0C0D10] px-3 py-2 text-xs text-[#B84A4A]">
          {error}
        </div>
      )}

      {checkResult?.has_update && (
        <div className="border border-[#3A404D] bg-[#0C0D10] p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-mono text-xs font-semibold text-[#EDEDEF]">
              {t.updater.updateAvailable}: v{checkResult.latest_version}
            </div>
            {checkResult.asset_name && (
              <div className="font-mono text-[11px] text-[#9A9FA8]">
                {checkResult.asset_name}
                {checkResult.asset_size ? ` (${formatBytes(checkResult.asset_size)})` : ""}
              </div>
            )}
          </div>

          {checkResult.release_notes && (
            <div>
              <div className="mb-1 text-[11px] text-[#656B76]">{t.updater.releaseNotes}</div>
              <pre className="max-h-28 overflow-auto border border-[#262A33] bg-[#121418] p-2 font-mono text-[11px] whitespace-pre-wrap text-[#9A9FA8]">
                {checkResult.release_notes}
              </pre>
            </div>
          )}

          {downloading && progress && (
            <div className="space-y-1">
              <div className="flex justify-between font-mono text-[11px] text-[#9A9FA8]">
                <span>{t.updater.downloading}</span>
                <span>
                  {progress.percent}% ({formatBytes(progress.downloaded)}
                  {progress.total > 0 ? ` / ${formatBytes(progress.total)}` : ""})
                </span>
              </div>
              <div className="h-2.5 w-full border border-[#262A33] bg-[#121418] p-0.5">
                <div
                  className="h-full bg-[#EDEDEF]"
                  style={{ width: `${Math.min(100, Math.max(2, progress.percent))}%` }}
                />
              </div>
            </div>
          )}

          {applyResult ? (
            <div className="space-y-2 border border-[#3D9970] bg-[#121418] p-2.5">
              <div className="text-xs text-[#EDEDEF]">{applyResult.message}</div>
              <div className="font-mono text-[11px] text-[#9A9FA8]">
                {t.updater.savedAt}: {applyResult.saved_path}
              </div>
              {applyResult.status === "ready_to_restart" && (
                <button
                  type="button"
                  onClick={() => void handleRestart()}
                  className="inline-flex items-center gap-1.5 bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.5} />
                  {t.updater.restartBtn}
                </button>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {tauriMode && checkResult.asset_url && checkResult.asset_name && (
                <button
                  type="button"
                  disabled={downloading}
                  onClick={() => void handleDownload()}
                  className="inline-flex items-center gap-1.5 bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] disabled:opacity-50 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                  {downloading ? t.updater.downloading : t.updater.downloadAndInstall}
                </button>
              )}
              <button
                type="button"
                onClick={() => void openExternalUrl(checkResult.release_url)}
                className="inline-flex items-center gap-1.5 border border-[#262A33] bg-[#191C22] px-3 py-1.5 text-xs text-[#EDEDEF] hover:border-[#3A404D] cursor-pointer"
              >
                <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.5} />
                {t.updater.openRelease}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
