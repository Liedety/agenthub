import { useEffect, useState } from "react";
import { GitBranch, Send } from "lucide-react";
import { apiRequest } from "../api/client";
import type { AgentItem, MessageItem, Project } from "../api/types";
import { MarkdownView } from "../components/MarkdownView";
import { StatusBadge } from "../components/StatusBadge";
import { useI18n } from "../i18n";

interface Props {
  project: Project;
  refreshTick: number;
  onProjectUpdated: () => void;
}

interface OverviewResponse {
  project: Project;
  task_counts: Record<string, number>;
  agents: AgentItem[];
  my_role: string;
}

export function OverviewPage({ project, refreshTick, onProjectUpdated }: Props) {
  const { t } = useI18n();
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [editingVision, setEditingVision] = useState(false);
  const [visionDraft, setVisionDraft] = useState(project.vision_md);
  const [msgText, setMsgText] = useState("");
  const [msgKind, setMsgKind] = useState("info");
  const [targetAgent, setTargetAgent] = useState("");

  const load = async () => {
    const [ov, msgs] = await Promise.all([
      apiRequest<OverviewResponse>(`/api/projects/${project.slug}/overview`),
      apiRequest<MessageItem[]>(`/api/projects/${project.slug}/messages?limit=60`),
    ]);
    setOverview(ov);
    setVisionDraft(ov.project.vision_md);
    setMessages(msgs);
  };

  useEffect(() => {
    void load();
  }, [project.slug, refreshTick]);

  const saveVision = async () => {
    await apiRequest(`/api/projects/${project.slug}`, {
      method: "PATCH",
      body: JSON.stringify({ vision_md: visionDraft }),
    });
    setEditingVision(false);
    onProjectUpdated();
    void load();
  };

  const sendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!msgText.trim()) return;
    await apiRequest(`/api/projects/${project.slug}/messages`, {
      method: "POST",
      body: JSON.stringify({
        body_md: msgText.trim(),
        kind: msgKind,
        to_agent_slug: targetAgent || null,
      }),
    });
    setMsgText("");
    void load();
  };

  const agents = overview?.agents || [];
  const counts = overview?.task_counts || {};

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        <div className="border border-[#262A33] bg-[#121418]">
          <div className="flex items-center justify-between border-b border-[#262A33] px-4 py-2.5">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
              {t.overview.vision}
            </span>
            {overview?.my_role !== "viewer" && (
              <button
                type="button"
                onClick={() => (editingVision ? saveVision() : setEditingVision(true))}
                className="border border-[#262A33] bg-[#191C22] px-2.5 py-1 text-xs text-[#EDEDEF] hover:border-[#3A404D] cursor-pointer"
              >
                {editingVision ? t.common.save : t.common.edit}
              </button>
            )}
          </div>
          <div className="p-4">
            {editingVision ? (
              <div className="space-y-2">
                <textarea
                  value={visionDraft}
                  onChange={(e) => setVisionDraft(e.target.value)}
                  rows={8}
                  className="w-full border border-[#262A33] bg-[#0C0D10] p-2.5 font-mono text-xs text-[#EDEDEF] focus:border-[#3A404D] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setEditingVision(false)}
                  className="border border-[#262A33] bg-[#191C22] px-2.5 py-1 text-xs text-[#9A9FA8] cursor-pointer"
                >
                  {t.common.cancel}
                </button>
              </div>
            ) : project.vision_md ? (
              <MarkdownView content={project.vision_md} />
            ) : (
              <div className="text-xs text-[#656B76]">--</div>
            )}
          </div>
        </div>

        <div className="border border-[#262A33] bg-[#121418]">
          <div className="border-b border-[#262A33] px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            {t.overview.inboxAndFeed}
          </div>
          <div className="max-h-96 space-y-2 overflow-y-auto p-4">
            {messages.length === 0 ? (
              <div className="text-xs text-[#656B76]">{t.overview.noMessages}</div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="border border-[#262A33] bg-[#0C0D10] p-2.5">
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[#656B76]">
                    <span>
                      <span className="text-[#EDEDEF]">
                        {m.from_agent_slug || m.from_user || "system"}
                      </span>
                      {m.to_agent_slug && <span> -&gt; {m.to_agent_slug}</span>}
                      {m.task_id && <span> #{m.task_id}</span>}
                    </span>
                    <span className="uppercase">{m.kind}</span>
                  </div>
                  <div className="text-xs text-[#C8CCD4] whitespace-pre-wrap">{m.body_md}</div>
                </div>
              ))
            )}
          </div>
          {overview?.my_role !== "viewer" && (
            <form
              onSubmit={sendMessage}
              className="flex flex-wrap items-center gap-2 border-t border-[#262A33] p-3"
            >
              <select
                value={msgKind}
                onChange={(e) => setMsgKind(e.target.value)}
                className="border border-[#262A33] bg-[#0C0D10] px-2 py-1.5 font-mono text-xs text-[#EDEDEF]"
              >
                <option value="info">info</option>
                <option value="question">question</option>
                <option value="handoff">handoff</option>
                <option value="review_request">review_request</option>
                <option value="blocker">blocker</option>
              </select>
              <select
                value={targetAgent}
                onChange={(e) => setTargetAgent(e.target.value)}
                className="border border-[#262A33] bg-[#0C0D10] px-2 py-1.5 font-mono text-xs text-[#EDEDEF]"
              >
                <option value="">@{t.common.all}</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.slug}>
                    @{a.slug}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={msgText}
                onChange={(e) => setMsgText(e.target.value)}
                placeholder={t.overview.postMessage}
                className="min-w-[180px] flex-1 border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF] placeholder-[#656B76] focus:border-[#3A404D] focus:outline-none"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" strokeWidth={1.5} />
                {t.overview.send}
              </button>
            </form>
          )}
        </div>
      </div>

      <div className="space-y-4">
        <div className="border border-[#262A33] bg-[#121418] p-4 space-y-2.5 text-xs">
          <div className="font-semibold uppercase tracking-wider text-[#EDEDEF]">
            {t.overview.gitRepo}
          </div>
          <div className="break-all font-mono text-[#9A9FA8]">
            {project.git_remote_url || "—"}
          </div>
          <div className="flex items-center gap-1.5 text-[#9A9FA8]">
            <GitBranch className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>{t.overview.defaultBranch}:</span>
            <code className="font-mono text-[#EDEDEF]">{project.default_branch}</code>
          </div>
        </div>

        <div className="border border-[#262A33] bg-[#121418] p-4">
          <div className="mb-3 text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            {t.overview.taskSummary}
          </div>
          <div className="grid grid-cols-2 gap-2">
            {["ready", "dispatched", "in_progress", "in_review", "blocked", "done"].map((st) => (
              <div
                key={st}
                className="flex items-center justify-between border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5"
              >
                <span className="font-mono text-[11px] uppercase text-[#9A9FA8]">{st}</span>
                <span className="font-mono text-xs font-semibold text-[#EDEDEF]">
                  {counts[st] || 0}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="border border-[#262A33] bg-[#121418] p-4">
          <div className="mb-3 text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            {t.overview.onlineAgents}
          </div>
          {agents.length === 0 ? (
            <div className="text-xs text-[#656B76]">{t.overview.noAgents}</div>
          ) : (
            <div className="space-y-2">
              {agents.map((a) => (
                <div key={a.id} className="border border-[#262A33] bg-[#0C0D10] p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-medium text-[#EDEDEF]">{a.slug}</span>
                    <StatusBadge status={a.status} />
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-[#656B76]">
                    <span>
                      {a.role} / {a.runner_kind} ({a.owner_username})
                    </span>
                    <span>{a.runner_connected ? t.overview.runnerOnline : t.overview.runnerManual}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
