import { useEffect, useState } from "react";
import { ChevronDown, GitBranch, Pencil, Plus, Send, Trash2, X } from "lucide-react";
import { apiRequest } from "../api/client";
import type { AgentItem, DocSummary, Project, TaskItem } from "../api/types";
import { AutopilotBar, type AutopilotState } from "../components/AutopilotBar";
import { CopyButton } from "../components/CopyButton";
import { DarkSelect } from "../components/DarkSelect";
import { MarkdownView } from "../components/MarkdownView";
import { StatusBadge } from "../components/StatusBadge";
import { useI18n } from "../i18n";

interface Props {
  project: Project;
  refreshTick: number;
  autopilotState: AutopilotState;
  onToggleAutopilot: (enabled: boolean) => void;
  onChangeAutopilotAgent: (agentSlug: string) => void;
  onStopAutopilotRun: () => void;
  onGoToAgents: () => void;
  onTasksChanged?: () => void;
}

const COLUMNS = ["ready", "dispatched", "in_progress", "in_review", "blocked", "done"] as const;
const ALL_STATUSES = [
  "backlog",
  "ready",
  "dispatched",
  "in_progress",
  "in_review",
  "blocked",
  "done",
  "cancelled",
] as const;

export function TasksPage({
  project,
  refreshTick,
  autopilotState,
  onToggleAutopilot,
  onChangeAutopilotAgent,
  onStopAutopilotRun,
  onGoToAgents,
  onTasksChanged,
}: Props) {
  const { t } = useI18n();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [docs, setDocs] = useState<DocSummary[]>([]);
  const [view, setView] = useState<"table" | "board">("table");
  const [selected, setSelected] = useState<TaskItem | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showCreateAdvanced, setShowCreateAdvanced] = useState(false);
  const [taskError, setTaskError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  // Create form
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [criteria, setCriteria] = useState("");
  const [priority, setPriority] = useState("medium");
  const [branch, setBranch] = useState("");
  const [assignee, setAssignee] = useState("");
  const [depIds, setDepIds] = useState<number[]>([]);
  const [docIds, setDocIds] = useState<string[]>([]);

  // Edit modal
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editCriteria, setEditCriteria] = useState("");
  const [editPriority, setEditPriority] = useState("medium");
  const [editAssignee, setEditAssignee] = useState("");
  const [editBranch, setEditBranch] = useState("");
  const [editPrUrl, setEditPrUrl] = useState("");
  const [editDepIds, setEditDepIds] = useState<number[]>([]);
  const [editDocIds, setEditDocIds] = useState<string[]>([]);

  // Dispatch modal
  const [dispatchTarget, setDispatchTarget] = useState<TaskItem | null>(null);
  const [dispatchAgent, setDispatchAgent] = useState("");
  const [dispatchInstr, setDispatchInstr] = useState("");

  const load = async () => {
    const [tRes, aRes, dRes] = await Promise.all([
      apiRequest<TaskItem[]>(`/api/projects/${project.slug}/tasks`),
      apiRequest<AgentItem[]>(`/api/projects/${project.slug}/agents`),
      apiRequest<DocSummary[]>(`/api/projects/${project.slug}/documents`),
    ]);
    setTasks(tRes);
    setAgents(aRes);
    setDocs(dRes);
    setSelected((prev) => (prev ? tRes.find((x) => x.id === prev.id) || null : null));
  };

  useEffect(() => {
    setSelected(null);
    setEditing(false);
    setConfirmDeleteId(null);
    setTaskError("");
    void load();
  }, [project.slug]);

  useEffect(() => {
    if (refreshTick > 0) {
      void load();
    }
  }, [refreshTick]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    await apiRequest(`/api/projects/${project.slug}/tasks`, {
      method: "POST",
      body: JSON.stringify({
        title: title.trim(),
        description_md: desc,
        acceptance_criteria_md: criteria,
        priority,
        git_branch: branch,
        assigned_agent_slug: assignee || null,
        depends_on_task_ids: depIds,
        linked_doc_ids: docIds,
      }),
    });
    setTitle("");
    setDesc("");
    setCriteria("");
    setBranch("");
    setAssignee("");
    setDepIds([]);
    setDocIds([]);
    setShowCreateAdvanced(false);
    setShowCreate(false);
    await load();
    onTasksChanged?.();
  };

  const handleDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispatchTarget || !dispatchAgent) return;
    await apiRequest(`/api/projects/${project.slug}/tasks/${dispatchTarget.id}/dispatch`, {
      method: "POST",
      body: JSON.stringify({
        target_agent_slug: dispatchAgent,
        instructions_md: dispatchInstr,
      }),
    });
    setDispatchTarget(null);
    setDispatchInstr("");
    await load();
  };

  const updateStatus = async (taskId: number, status: string) => {
    setTaskError("");
    try {
      await apiRequest(`/api/projects/${project.slug}/tasks/${taskId}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      await load();
      onTasksChanged?.();
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : "Failed to update task status");
    }
  };

  const openEditModal = (task: TaskItem) => {
    setTaskError("");
    setEditTitle(task.title);
    setEditDesc(task.description_md);
    setEditCriteria(task.acceptance_criteria_md);
    setEditPriority(task.priority);
    setEditAssignee(task.assigned_agent_slug || "");
    setEditBranch(task.git_branch);
    setEditPrUrl(task.pr_url || "");
    setEditDepIds(task.depends_on.map((d) => d.id));
    setEditDocIds([...task.linked_doc_ids]);
    setEditing(true);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !editTitle.trim()) return;
    setTaskError("");
    try {
      await apiRequest(`/api/projects/${project.slug}/tasks/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          title: editTitle.trim(),
          description_md: editDesc,
          acceptance_criteria_md: editCriteria,
          priority: editPriority,
          assigned_agent_slug: editAssignee || null,
          clear_assignee: !editAssignee,
          git_branch: editBranch.trim(),
          pr_url: editPrUrl.trim(),
          depends_on_task_ids: editDepIds,
          linked_doc_ids: editDocIds,
        }),
      });
      setEditing(false);
      await load();
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : "Failed to save task");
    }
  };

  const handleDeleteTask = async (taskId: number) => {
    setTaskError("");
    try {
      await apiRequest(`/api/projects/${project.slug}/tasks/${taskId}`, {
        method: "DELETE",
      });
      setConfirmDeleteId(null);
      setSelected(null);
      setEditing(false);
      await load();
      onTasksChanged?.();
    } catch (err) {
      setTaskError(err instanceof Error ? err.message : "Failed to delete task");
    }
  };

  const toggleDep = (id: number) => {
    setDepIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const toggleDoc = (id: string) => {
    setDocIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const toggleEditDep = (id: number) => {
    setEditDepIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const toggleEditDoc = (id: string) => {
    setEditDocIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const buildTaskPrompt = (task: TaskItem) => {
    const base = task.git_base_branch || project.default_branch || "main";
    const branchLine = task.git_branch ? `Branch: ${task.git_branch} (base: ${base})\n` : "";
    return (
      `Project: ${project.name} (${project.slug})\n` +
      `Task #${task.id}: ${task.title}\n` +
      branchLine +
      `\nProtocol:\n` +
      `1. Call get_task_context(project_slug="${project.slug}", task_id=${task.id}) via AgentHub MCP.\n` +
      `2. Work on git branch ${task.git_branch || base} from ${base}.\n` +
      `3. Report result via complete_task_run(project_slug="${project.slug}", task_id=${task.id}, summary_md="...", status="in_review").`
    );
  };

  return (
    <div className="space-y-4">
      <AutopilotBar
        project={project}
        agents={agents}
        state={autopilotState}
        onToggleEnabled={onToggleAutopilot}
        onChangeAgent={onChangeAutopilotAgent}
        onStopRun={onStopAutopilotRun}
        onGoToAgents={onGoToAgents}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex border border-[#262A33]">
          <button
            type="button"
            onClick={() => setView("table")}
            className={`px-3 py-1 text-xs cursor-pointer ${
              view === "table"
                ? "bg-[#EDEDEF] text-[#0C0D10] font-semibold"
                : "bg-[#121418] text-[#9A9FA8]"
            }`}
          >
            {t.tasks.table}
          </button>
          <button
            type="button"
            onClick={() => setView("board")}
            className={`px-3 py-1 text-xs cursor-pointer ${
              view === "board"
                ? "bg-[#EDEDEF] text-[#0C0D10] font-semibold"
                : "bg-[#121418] text-[#9A9FA8]"
            }`}
          >
            {t.tasks.board}
          </button>
        </div>

        {project.my_role !== "viewer" && (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
            {t.tasks.newTask}
          </button>
        )}
      </div>

      {view === "table" ? (
        <div className="overflow-x-auto border border-[#262A33] bg-[#121418]">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#262A33] bg-[#0C0D10] font-mono text-[11px] uppercase text-[#656B76]">
                <th className="px-3 py-2">ID</th>
                <th className="px-3 py-2">{t.tasks.title}</th>
                <th className="px-3 py-2">{t.common.status}</th>
                <th className="px-3 py-2">{t.tasks.assignee}</th>
                <th className="px-3 py-2 text-right">{t.common.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#262A33]">
              {tasks.map((task) => (
                <tr
                  key={task.id}
                  onClick={() => setSelected(task)}
                  className="hover:bg-[#191C22] cursor-pointer"
                >
                  <td className="px-3 py-2 font-mono text-[#9A9FA8]">#{task.id}</td>
                  <td className="px-3 py-2 font-medium text-[#EDEDEF]">
                    {task.title}
                    {task.depends_on.length > 0 && (
                      <span className="ml-2 font-mono text-[11px] text-[#656B76]">
                        deps: {task.depends_on.map((d) => `#${d.id}`).join(", ")}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <StatusBadge status={task.status} />
                  </td>
                  <td className="px-3 py-2 font-mono text-[#9A9FA8]">
                    {task.assigned_agent_slug || "—"}
                  </td>
                  <td
                    className="px-3 py-2 text-right"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {project.my_role !== "viewer" && task.is_unblocked && task.status !== "done" && (
                      <button
                        type="button"
                        onClick={() => {
                          setDispatchTarget(task);
                          setDispatchAgent(
                            task.assigned_agent_slug ||
                              agents.find((a) => a.role === "worker")?.slug ||
                              agents[0]?.slug ||
                              ""
                          );
                        }}
                        className="border border-[#262A33] bg-[#191C22] px-2 py-1 text-[11px] text-[#EDEDEF] hover:border-[#3A404D] cursor-pointer"
                      >
                        {t.tasks.dispatch}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {COLUMNS.map((col) => {
            const items = tasks.filter((x) => x.status === col);
            return (
              <div key={col} className="border border-[#262A33] bg-[#121418]">
                <div className="flex items-center justify-between border-b border-[#262A33] px-3 py-2">
                  <span className="font-mono text-[11px] uppercase text-[#9A9FA8]">{col}</span>
                  <span className="font-mono text-[11px] text-[#656B76]">{items.length}</span>
                </div>
                <div className="space-y-2 p-2">
                  {items.map((task) => (
                    <button
                      key={task.id}
                      type="button"
                      onClick={() => setSelected(task)}
                      className="block w-full border border-[#262A33] bg-[#0C0D10] p-2.5 text-left hover:border-[#3A404D] cursor-pointer"
                    >
                      <div className="flex items-center justify-between font-mono text-[11px] text-[#656B76]">
                        <span>#{task.id}</span>
                        <span className="uppercase">{task.priority}</span>
                      </div>
                      <div className="mt-1 text-xs font-medium text-[#EDEDEF]">{task.title}</div>
                      {task.assigned_agent_slug && (
                        <div className="mt-1.5 font-mono text-[11px] text-[#9A9FA8]">
                          @{task.assigned_agent_slug}
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {selected && (
        <div className="border border-[#3A404D] bg-[#121418] p-4 space-y-3">
          {taskError && (
            <div className="border border-[#B84A4A] bg-[#0C0D10] px-3 py-2 text-xs text-[#B84A4A]">
              {taskError}
            </div>
          )}
          <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#262A33] pb-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-[#9A9FA8]">#{selected.id}</span>
                <StatusBadge status={selected.status} />
                <span className="font-mono text-[11px] uppercase text-[#656B76]">
                  {selected.is_unblocked ? t.tasks.unblocked : t.tasks.blockedByDeps}
                </span>
              </div>
              <h3 className="mt-1 text-base font-semibold text-[#EDEDEF]">{selected.title}</h3>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selected.git_branch && (
                <CopyButton
                  text={`git checkout -b ${selected.git_branch} ${selected.git_base_branch || "main"}`}
                  label={t.tasks.copyGitCmd}
                />
              )}
              <CopyButton text={buildTaskPrompt(selected)} label={t.tasks.copyPrompt} />
              {project.my_role !== "viewer" && (
                <>
                  <div className="w-36">
                    <DarkSelect
                      ariaLabel={t.tasks.changeStatus}
                      value={selected.status}
                      onChange={(val) => void updateStatus(selected.id, val)}
                      options={ALL_STATUSES.map((st) => ({ value: st, label: st }))}
                      className="w-full font-mono"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => openEditModal(selected)}
                    className="inline-flex items-center gap-1 border border-[#262A33] bg-[#191C22] px-2.5 py-1 text-xs text-[#EDEDEF] hover:border-[#3A404D] cursor-pointer"
                  >
                    <Pencil className="h-3 w-3" strokeWidth={1.5} />
                    {t.common.edit}
                  </button>
                  {selected.is_unblocked && selected.status !== "done" && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setDispatchTarget(selected);
                          setDispatchAgent(
                            selected.assigned_agent_slug ||
                              agents.find((a) => a.role === "worker")?.slug ||
                              agents[0]?.slug ||
                              ""
                          );
                        }}
                        className="inline-flex items-center gap-1.5 bg-[#EDEDEF] px-2.5 py-1 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] cursor-pointer"
                      >
                        <Send className="h-3.5 w-3.5" strokeWidth={1.5} />
                        {t.tasks.dispatch}
                      </button>
                      <button
                        type="button"
                        onClick={() => void updateStatus(selected.id, "done")}
                        className="border border-[#3D9970] bg-[#191C22] px-2.5 py-1 text-xs text-[#3D9970] hover:bg-[#20242C] cursor-pointer"
                      >
                        {t.tasks.markDone}
                      </button>
                    </>
                  )}
                  {confirmDeleteId === selected.id ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleDeleteTask(selected.id)}
                        className="border border-[#B84A4A] bg-[#B84A4A] px-2.5 py-1 text-xs font-semibold text-[#0C0D10] cursor-pointer"
                      >
                        {t.common.confirmDelete}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="border border-[#262A33] bg-[#191C22] px-2 py-1 text-xs text-[#9A9FA8] cursor-pointer"
                      >
                        {t.common.cancel}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(selected.id)}
                      className="inline-flex items-center gap-1 border border-[#262A33] bg-[#191C22] px-2 py-1 text-xs text-[#B84A4A] hover:border-[#B84A4A] cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" strokeWidth={1.5} />
                      {t.tasks.deleteTask}
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setConfirmDeleteId(null);
                  setSelected(null);
                }}
                className="text-[#9A9FA8] hover:text-[#EDEDEF] cursor-pointer"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <div className="mb-1 font-mono text-[11px] uppercase text-[#656B76]">
                {t.tasks.description}
              </div>
              <MarkdownView content={selected.description_md || "—"} />
            </div>
            <div>
              <div className="mb-1 font-mono text-[11px] uppercase text-[#656B76]">
                {t.tasks.acceptance}
              </div>
              <MarkdownView content={selected.acceptance_criteria_md || "—"} />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 border-t border-[#262A33] pt-3 font-mono text-[11px] text-[#9A9FA8]">
            <span className="inline-flex items-center gap-1">
              <GitBranch className="h-3.5 w-3.5" strokeWidth={1.5} />
              {selected.git_branch} ({selected.git_base_branch})
            </span>
            {selected.pr_url && <span>PR: {selected.pr_url}</span>}
            {selected.latest_run?.summary_md && (
              <span className="text-[#EDEDEF]">Run summary: {selected.latest_run.summary_md}</span>
            )}
          </div>
        </div>
      )}

      {showCreate && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4">
          <form
            onSubmit={handleCreate}
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto border border-[#3A404D] bg-[#121418] p-5 space-y-3"
          >
            <div className="flex items-center justify-between border-b border-[#262A33] pb-2">
              <span className="text-sm font-semibold text-[#EDEDEF]">{t.tasks.newTask}</span>
              <button type="button" onClick={() => setShowCreate(false)} className="cursor-pointer">
                <X className="h-4 w-4 text-[#9A9FA8]" strokeWidth={1.5} />
              </button>
            </div>

            <div>
              <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.title}</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF]"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.description}</label>
              <textarea
                rows={3}
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] p-2 font-mono text-xs text-[#EDEDEF]"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.assignee}</label>
              <DarkSelect
                value={assignee}
                onChange={setAssignee}
                options={[
                  { value: "", label: t.tasks.clearAssignee },
                  ...agents.map((a) => ({ value: a.slug, label: `${a.slug} (${a.runner_kind})` })),
                ]}
                className="w-full font-mono"
              />
            </div>

            <button
              type="button"
              onClick={() => setShowCreateAdvanced((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[11px] text-[#9A9FA8] hover:text-[#EDEDEF] cursor-pointer"
            >
              <ChevronDown
                className={`h-3 w-3 transition-transform ${showCreateAdvanced ? "rotate-180" : ""}`}
                strokeWidth={1.5}
              />
              {showCreateAdvanced ? t.tasks.hideAdvanced : t.tasks.advancedToggle}
            </button>

            {showCreateAdvanced && (
              <div className="space-y-3 border-t border-[#262A33] pt-3">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.priority}</label>
                    <DarkSelect
                      value={priority}
                      onChange={setPriority}
                      options={[
                        { value: "low", label: "low" },
                        { value: "medium", label: "medium" },
                        { value: "high", label: "high" },
                        { value: "urgent", label: "urgent" },
                      ]}
                      className="w-full font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.branch}</label>
                    <input
                      type="text"
                      value={branch}
                      onChange={(e) => setBranch(e.target.value)}
                      placeholder="auto: task/id-slug"
                      className="w-full border border-[#262A33] bg-[#0C0D10] px-2 py-1.5 font-mono text-xs text-[#EDEDEF]"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.acceptance}</label>
                  <textarea
                    rows={3}
                    value={criteria}
                    onChange={(e) => setCriteria(e.target.value)}
                    className="w-full border border-[#262A33] bg-[#0C0D10] p-2 font-mono text-xs text-[#EDEDEF]"
                  />
                </div>

                {tasks.length > 0 && (
                  <div>
                    <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.dependencies}</label>
                    <div className="flex flex-wrap gap-1.5">
                      {tasks.map((tk) => (
                        <button
                          key={tk.id}
                          type="button"
                          onClick={() => toggleDep(tk.id)}
                          className={`border px-2 py-0.5 font-mono text-[11px] cursor-pointer ${
                            depIds.includes(tk.id)
                              ? "border-[#EDEDEF] bg-[#EDEDEF] text-[#0C0D10]"
                              : "border-[#262A33] bg-[#0C0D10] text-[#9A9FA8]"
                          }`}
                        >
                          #{tk.id}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {docs.length > 0 && (
                  <div>
                    <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.linkedDocs}</label>
                    <div className="flex flex-wrap gap-1.5">
                      {docs.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => toggleDoc(d.id)}
                          className={`border px-2 py-0.5 font-mono text-[11px] cursor-pointer ${
                            docIds.includes(d.id)
                              ? "border-[#EDEDEF] bg-[#EDEDEF] text-[#0C0D10]"
                              : "border-[#262A33] bg-[#0C0D10] text-[#9A9FA8]"
                          }`}
                        >
                          {d.path}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="border border-[#262A33] bg-[#191C22] px-3 py-1.5 text-xs text-[#9A9FA8] cursor-pointer"
              >
                {t.common.cancel}
              </button>
              <button
                type="submit"
                className="bg-[#EDEDEF] px-4 py-1.5 text-xs font-semibold text-[#0C0D10] cursor-pointer"
              >
                {t.common.create}
              </button>
            </div>
          </form>
        </div>
      )}

      {editing && selected && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4">
          <form
            onSubmit={handleSaveEdit}
            className="max-h-[90vh] w-full max-w-xl overflow-y-auto border border-[#3A404D] bg-[#121418] p-5 space-y-3"
          >
            <div className="flex items-center justify-between border-b border-[#262A33] pb-2">
              <span className="text-sm font-semibold text-[#EDEDEF]">
                {t.tasks.editTask} (#{selected.id})
              </span>
              <button type="button" onClick={() => setEditing(false)} className="cursor-pointer">
                <X className="h-4 w-4 text-[#9A9FA8]" strokeWidth={1.5} />
              </button>
            </div>

            <div>
              <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.title}</label>
              <input
                type="text"
                required
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF]"
              />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.priority}</label>
                <DarkSelect
                  value={editPriority}
                  onChange={setEditPriority}
                  options={[
                    { value: "low", label: "low" },
                    { value: "medium", label: "medium" },
                    { value: "high", label: "high" },
                    { value: "urgent", label: "urgent" },
                  ]}
                  className="w-full font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.assignee}</label>
                <DarkSelect
                  value={editAssignee}
                  onChange={setEditAssignee}
                  options={[
                    { value: "", label: t.tasks.clearAssignee },
                    ...agents.map((a) => ({ value: a.slug, label: a.slug })),
                  ]}
                  className="w-full font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.branch}</label>
                <input
                  type="text"
                  value={editBranch}
                  onChange={(e) => setEditBranch(e.target.value)}
                  className="w-full border border-[#262A33] bg-[#0C0D10] px-2 py-1.5 font-mono text-xs text-[#EDEDEF]"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.prUrl}</label>
              <input
                type="text"
                value={editPrUrl}
                onChange={(e) => setEditPrUrl(e.target.value)}
                placeholder="https://github.com/..."
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF]"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.description}</label>
              <textarea
                rows={4}
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] p-2 font-mono text-xs text-[#EDEDEF]"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.acceptance}</label>
              <textarea
                rows={3}
                value={editCriteria}
                onChange={(e) => setEditCriteria(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] p-2 font-mono text-xs text-[#EDEDEF]"
              />
            </div>

            {tasks.some((tk) => tk.id !== selected.id) && (
              <div>
                <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.dependencies}</label>
                <div className="flex flex-wrap gap-1.5">
                  {tasks
                    .filter((tk) => tk.id !== selected.id)
                    .map((tk) => (
                      <button
                        key={tk.id}
                        type="button"
                        onClick={() => toggleEditDep(tk.id)}
                        className={`border px-2 py-0.5 font-mono text-[11px] cursor-pointer ${
                          editDepIds.includes(tk.id)
                            ? "border-[#EDEDEF] bg-[#EDEDEF] text-[#0C0D10]"
                            : "border-[#262A33] bg-[#0C0D10] text-[#9A9FA8]"
                        }`}
                      >
                        #{tk.id}
                      </button>
                    ))}
                </div>
              </div>
            )}

            {docs.length > 0 && (
              <div>
                <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.linkedDocs}</label>
                <div className="flex flex-wrap gap-1.5">
                  {docs.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => toggleEditDoc(d.id)}
                      className={`border px-2 py-0.5 font-mono text-[11px] cursor-pointer ${
                        editDocIds.includes(d.id)
                          ? "border-[#EDEDEF] bg-[#EDEDEF] text-[#0C0D10]"
                          : "border-[#262A33] bg-[#0C0D10] text-[#9A9FA8]"
                      }`}
                    >
                      {d.path}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="border border-[#262A33] bg-[#191C22] px-3 py-1.5 text-xs text-[#9A9FA8] cursor-pointer"
              >
                {t.common.cancel}
              </button>
              <button
                type="submit"
                className="bg-[#EDEDEF] px-4 py-1.5 text-xs font-semibold text-[#0C0D10] cursor-pointer"
              >
                {t.common.save}
              </button>
            </div>
          </form>
        </div>
      )}

      {dispatchTarget && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4">
          <form
            onSubmit={handleDispatch}
            className="w-full max-w-md border border-[#3A404D] bg-[#121418] p-5 space-y-3"
          >
            <div className="flex items-center justify-between border-b border-[#262A33] pb-2">
              <span className="text-sm font-semibold text-[#EDEDEF]">
                {t.tasks.dispatchTitle} (#{dispatchTarget.id})
              </span>
              <button
                type="button"
                onClick={() => setDispatchTarget(null)}
                className="cursor-pointer"
              >
                <X className="h-4 w-4 text-[#9A9FA8]" strokeWidth={1.5} />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.targetAgent}</label>
              <DarkSelect
                value={dispatchAgent}
                onChange={setDispatchAgent}
                options={agents.map((a) => ({
                  value: a.slug,
                  label: `${a.slug} (${a.runner_kind} · ${a.status})`,
                }))}
                className="w-full font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#9A9FA8]">{t.tasks.instructions}</label>
              <textarea
                rows={4}
                value={dispatchInstr}
                onChange={(e) => setDispatchInstr(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] p-2 font-mono text-xs text-[#EDEDEF]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDispatchTarget(null)}
                className="border border-[#262A33] bg-[#191C22] px-3 py-1.5 text-xs text-[#9A9FA8] cursor-pointer"
              >
                {t.common.cancel}
              </button>
              <button
                type="submit"
                className="bg-[#EDEDEF] px-4 py-1.5 text-xs font-semibold text-[#0C0D10] cursor-pointer"
              >
                {t.tasks.sendDispatch}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
