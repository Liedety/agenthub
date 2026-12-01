import { useEffect, useState } from "react";
import { Play, Square, Terminal, X } from "lucide-react";
import { apiRequest, getHubUrl } from "../api/client";
import type { PendingDispatch } from "../api/types";
import { useI18n } from "../i18n";
import { copyText, isTauri, tauriInvoke } from "../lib/platform";

interface Props {
  dispatch: PendingDispatch;
  onClose: () => void;
  onResolved: (runId: string) => void;
}

export function DispatchApprovalModal({ dispatch, onClose, onResolved }: Props) {
  const { t } = useI18n();
  const [prompt, setPrompt] = useState(dispatch.instructions_md);
  const [rejectReason, setRejectReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [logs, setLogs] = useState<string[]>([]);
  const [runningId, setRunningId] = useState<string | null>(null);
  const tauriMode = isTauri();

  useEffect(() => {
    setPrompt(dispatch.instructions_md);
  }, [dispatch]);

  const gitCmd = dispatch.git_branch
    ? `git checkout -b ${dispatch.git_branch} ${dispatch.git_base_branch || "main"}`
    : "";

  const handleApprove = async () => {
    setBusy(true);
    setError("");
    try {
      const mode = tauriMode ? "approved" : "manual";
      await apiRequest(`/api/projects/${dispatch.project_slug}/runs/${dispatch.run_id}/approve`, {
        method: "POST",
        body: JSON.stringify({ mode, edited_instructions_md: prompt }),
      });

      if (!tauriMode) {
        const bundle = gitCmd ? `${gitCmd}\n\n${prompt}` : prompt;
        await copyText(bundle);
        onResolved(dispatch.run_id);
        return;
      }

      // Desktop Tauri runner path
      const runnerCfgRaw = localStorage.getItem(`agenthub_runner_${dispatch.project_slug}`);
      const runnerCfg = runnerCfgRaw ? JSON.parse(runnerCfgRaw) : {};
      let workDir: string = runnerCfg.repoPath || "";

      if (workDir && runnerCfg.useWorktree !== false && dispatch.git_branch) {
        setLogs((prev) => [...prev, `[git] preparing worktree for ${dispatch.git_branch}...`]);
        workDir = await tauriInvoke<string>("prepare_task_worktree", {
          repoPath: workDir,
          branch: dispatch.git_branch,
          baseBranch: dispatch.git_base_branch || "main",
          taskId: dispatch.task_id,
        });
        setLogs((prev) => [...prev, `[git] worktree ready: ${workDir}`]);
      }

      const started = await tauriInvoke<string>("launch_local_agent", {
        runId: dispatch.run_id,
        runnerKind: dispatch.runner_kind,
        binaryOverride: runnerCfg.cliOverride || null,
        workDir: workDir || ".",
        prompt,
        hubUrl: getHubUrl(),
      });
      setRunningId(started);
      setLogs((prev) => [...prev, `[runner] started ${dispatch.runner_kind} (${started})`]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to approve dispatch");
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/api/projects/${dispatch.project_slug}/runs/${dispatch.run_id}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason: rejectReason }),
      });
      onResolved(dispatch.run_id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to reject dispatch");
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    if (!runningId) return;
    try {
      await tauriInvoke("stop_local_agent", { runId: runningId });
      setLogs((prev) => [...prev, "[runner] stop signal sent"]);
      setRunningId(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to stop runner");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col border border-[#3A404D] bg-[#121418]">
        <div className="flex items-center justify-between border-b border-[#262A33] px-4 py-3">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-[#EDEDEF]" strokeWidth={1.5} />
            <span className="text-sm font-semibold text-[#EDEDEF]">{t.dispatchModal.title}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[#9A9FA8] hover:text-[#EDEDEF] cursor-pointer"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          <div className="grid grid-cols-2 gap-2 border border-[#262A33] bg-[#0C0D10] p-3 text-xs">
            <div>
              <span className="text-[#656B76]">{t.dispatchModal.project}: </span>
              <span className="font-mono text-[#EDEDEF]">{dispatch.project_slug}</span>
            </div>
            <div>
              <span className="text-[#656B76]">{t.dispatchModal.agent}: </span>
              <span className="font-mono text-[#EDEDEF]">
                {dispatch.agent_slug} ({dispatch.runner_kind})
              </span>
            </div>
            <div className="col-span-2">
              <span className="text-[#656B76]">{t.dispatchModal.task}: </span>
              <span className="font-mono text-[#EDEDEF]">#{dispatch.task_id}</span>{" "}
              <span className="text-[#EDEDEF]">{dispatch.task_title}</span>
            </div>
            {dispatch.git_branch && (
              <div className="col-span-2">
                <span className="text-[#656B76]">{t.dispatchModal.branch}: </span>
                <code className="font-mono text-[#EDEDEF]">{dispatch.git_branch}</code>
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs text-[#9A9FA8]">
              {t.dispatchModal.promptLabel}
            </label>
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={9}
              className="w-full border border-[#262A33] bg-[#0C0D10] p-2.5 font-mono text-xs text-[#EDEDEF] focus:border-[#3A404D] focus:outline-none"
            />
          </div>

          <div>
            <input
              type="text"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder={t.dispatchModal.rejectReason}
              className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF] placeholder-[#656B76] focus:border-[#3A404D] focus:outline-none"
            />
          </div>

          {logs.length > 0 && (
            <div>
              <div className="mb-1 text-xs text-[#9A9FA8]">{t.dispatchModal.runnerLogs}</div>
              <pre className="max-h-36 overflow-y-auto border border-[#262A33] bg-[#0C0D10] p-2 font-mono text-[11px] text-[#9A9FA8]">
                {logs.join("\n")}
              </pre>
            </div>
          )}

          {error && (
            <div className="border border-[#B84A4A] bg-[#191C22] px-3 py-2 text-xs text-[#B84A4A]">
              {error}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#262A33] px-4 py-3">
          <button
            type="button"
            disabled={busy}
            onClick={handleReject}
            className="border border-[#B84A4A] bg-[#191C22] px-3 py-1.5 text-xs font-medium text-[#B84A4A] hover:bg-[#20242C] disabled:opacity-50 cursor-pointer"
          >
            {t.dispatchModal.reject}
          </button>

          <div className="flex items-center gap-2">
            {runningId && (
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex items-center gap-1.5 border border-[#B84A4A] bg-[#191C22] px-3 py-1.5 text-xs font-medium text-[#B84A4A] cursor-pointer"
              >
                <Square className="h-3.5 w-3.5" strokeWidth={1.5} />
                {t.dispatchModal.stopRunner}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={handleApprove}
              className="inline-flex items-center gap-1.5 bg-[#EDEDEF] px-3.5 py-1.5 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] disabled:opacity-50 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
              {tauriMode ? t.dispatchModal.approveAndRun : t.dispatchModal.approveAndCopy}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
