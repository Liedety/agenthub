import { useState } from "react";
import { Radio, Square, Terminal } from "lucide-react";
import type { AgentItem, Project } from "../api/types";
import { useI18n } from "../i18n";
import { isTauri } from "../lib/platform";
import { CopyButton } from "./CopyButton";
import { DarkSelect } from "./DarkSelect";

export const CLI_RUNNER_KINDS = new Set(["opencode", "claude_code", "codex", "gemini_cli"]);

export function buildWatchPrompt(projectSlug: string, agentSlug?: string): string {
  const agentHint = agentSlug ? ` (agent: ${agentSlug})` : "";
  return (
    `Autonomous Watch Mode for AgentHub project "${projectSlug}"${agentHint}:\n` +
    `1. Call get_agent_brief(project_slug="${projectSlug}") first to load project vision, specs, and context.\n` +
    `2. Enter a continuous watch loop: call wait_for_task(project_slug="${projectSlug}", timeout_seconds=45, auto_claim=true).\n` +
    `3. If wait_for_task returns status="idle", immediately call wait_for_task again without stopping until work arrives.\n` +
    `4. When status="task_ready", read task_context and linked documents, implement the solution on git_branch, run tests/checks, and submit via complete_task_run(project_slug="${projectSlug}", task_id=..., summary_md="...", status="in_review").\n` +
    `5. When status="messages_ready", process unread_messages, reply via post_message, acknowledge via ack_messages, and continue calling wait_for_task.`
  );
}

export interface AutopilotState {
  enabled: boolean;
  agentSlug: string;
  runningRunId: string | null;
  runningTaskId: number | null;
  runningTaskTitle: string | null;
  logs: string[];
  lastError: string;
  lastCheckedAt: string | null;
  waitingTasksCount: number;
}

interface Props {
  project: Project;
  agents: AgentItem[];
  state: AutopilotState;
  onToggleEnabled: (enabled: boolean) => void;
  onChangeAgent: (agentSlug: string) => void;
  onStopRun: () => void;
  onGoToAgents?: () => void;
}

export function AutopilotBar({
  project,
  agents,
  state,
  onToggleEnabled,
  onChangeAgent,
  onStopRun,
  onGoToAgents,
}: Props) {
  const { t } = useI18n();
  const [showLogs, setShowLogs] = useState(false);
  const tauriMode = isTauri();

  const selectedAgent =
    agents.find((a) => a.slug === state.agentSlug) || agents[0] || null;

  let hasCliOverride = false;
  if (tauriMode) {
    try {
      const raw = localStorage.getItem(`agenthub_runner_${project.slug}`);
      hasCliOverride = Boolean(raw && String(JSON.parse(raw).cliOverride || "").trim());
    } catch {
      // Ignore
    }
  }
  const isCliMode =
    tauriMode &&
    selectedAgent !== null &&
    (CLI_RUNNER_KINDS.has(selectedAgent.runner_kind) || hasCliOverride);

  if (agents.length === 0) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 border border-[#262A33] bg-[#121418] px-3.5 py-2.5 text-xs">
        <div className="flex items-center gap-2 text-[#9A9FA8]">
          <Radio className="h-3.5 w-3.5 text-[#656B76]" strokeWidth={1.5} />
          <span>{t.autopilot.noAgentsHint}</span>
        </div>
        {onGoToAgents && (
          <button
            type="button"
            onClick={onGoToAgents}
            className="border border-[#262A33] bg-[#191C22] px-2.5 py-1 text-xs text-[#EDEDEF] hover:border-[#3A404D] cursor-pointer"
          >
            {t.nav.agents}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="border border-[#262A33] bg-[#121418] px-3.5 py-2.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="h-2 w-2 rounded-full"
            style={{ backgroundColor: state.enabled ? "#3D9970" : "#656B76" }}
          />
          <span className="text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            {t.autopilot.title}
          </span>

          <div className="w-52">
            <DarkSelect
              ariaLabel={t.autopilot.selectAgent}
              value={selectedAgent?.slug || ""}
              onChange={onChangeAgent}
              options={agents.map((a) => ({
                value: a.slug,
                label: `${a.slug} (${a.runner_kind})`,
              }))}
              className="w-full font-mono"
            />
          </div>

          <button
            type="button"
            onClick={() => onToggleEnabled(!state.enabled)}
            className={`px-2.5 py-1 font-mono text-[11px] font-semibold cursor-pointer ${
              state.enabled
                ? "border border-[#3D9970] bg-[#191C22] text-[#3D9970]"
                : "border border-[#262A33] bg-[#191C22] text-[#9A9FA8] hover:text-[#EDEDEF]"
            }`}
          >
            {state.enabled ? t.autopilot.on : t.autopilot.off}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isCliMode && selectedAgent && (
            <CopyButton
              text={buildWatchPrompt(project.slug, selectedAgent.slug)}
              label={t.autopilot.copyWatchPrompt}
            />
          )}

          {isCliMode && (
            <>
              <button
                type="button"
                onClick={() => setShowLogs((prev) => !prev)}
                className="inline-flex items-center gap-1 border border-[#262A33] bg-[#191C22] px-2.5 py-1 text-xs text-[#9A9FA8] hover:text-[#EDEDEF] cursor-pointer"
              >
                <Terminal className="h-3 w-3" strokeWidth={1.5} />
                {showLogs ? t.autopilot.hideLogs : t.autopilot.showLogs} ({state.logs.length})
              </button>
              {state.runningRunId && (
                <button
                  type="button"
                  onClick={onStopRun}
                  className="inline-flex items-center gap-1 border border-[#B84A4A] bg-[#191C22] px-2.5 py-1 text-xs text-[#B84A4A] cursor-pointer"
                >
                  <Square className="h-3 w-3" strokeWidth={1.5} />
                  {t.autopilot.stopRun}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {state.enabled && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#9A9FA8]">
          <span>
            {isCliMode
              ? state.runningTaskId
                ? `${t.autopilot.cliRunning} #${state.runningTaskId}: ${state.runningTaskTitle || ""}`
                : t.autopilot.cliWaiting
              : state.waitingTasksCount > 0
              ? `${state.waitingTasksCount} ${t.autopilot.waitingTasksNotice}`
              : t.autopilot.guiWatchHint}
          </span>
          {state.lastCheckedAt && (
            <span className="font-mono text-[#656B76]">
              {t.autopilot.lastActivity}: {state.lastCheckedAt}
            </span>
          )}
        </div>
      )}

      {state.lastError && (
        <div className="border border-[#B84A4A] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-[11px] text-[#B84A4A]">
          {state.lastError}
        </div>
      )}

      {showLogs && isCliMode && (
        <pre className="max-h-40 overflow-y-auto border border-[#262A33] bg-[#0C0D10] p-2 font-mono text-[11px] text-[#9A9FA8]">
          {state.logs.length > 0 ? state.logs.join("\n") : "(waiting for runner output)"}
        </pre>
      )}
    </div>
  );
}
