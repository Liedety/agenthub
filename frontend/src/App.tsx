import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpCircle,
  Bell,
  BookOpen,
  Bot,
  Check,
  CheckSquare,
  FileText,
  FolderPlus,
  LayoutDashboard,
  LogOut,
  Settings,
  Shield,
  X,
} from "lucide-react";
import { apiRequest, getHubUrl, getJwt, setJwt } from "./api/client";
import type { AgentItem, PendingDispatch, Project, TaskItem, User } from "./api/types";
import { connectUiWebSocket } from "./api/ws";
import { type AutopilotState, CLI_RUNNER_KINDS } from "./components/AutopilotBar";
import { DarkSelect } from "./components/DarkSelect";
import { DispatchApprovalModal } from "./components/DispatchApprovalModal";
import { useI18n } from "./i18n";
import {
  checkGitHubUpdate,
  getHostNetworkInfo,
  getLocalServerStatus,
  type HostServerStatus,
  isTauri,
  sendDesktopNotification,
  tauriInvoke,
  tauriListen,
  type UpdateCheckResult,
} from "./lib/platform";
import { AccessPage } from "./pages/AccessPage";
import { AgentsPage } from "./pages/AgentsPage";
import { AuthPage } from "./pages/AuthPage";
import { GuidePage } from "./pages/GuidePage";
import { KnowledgePage } from "./pages/KnowledgePage";
import { OverviewPage } from "./pages/OverviewPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TasksPage } from "./pages/TasksPage";

type TabId = "overview" | "knowledge" | "tasks" | "agents" | "access" | "guide" | "settings";

interface ClaimResponse {
  claimed: boolean;
  task_context: {
    run_id?: string;
    project: { slug: string; name: string; default_branch: string };
    task: TaskItem;
    linked_documents: Array<{ path: string; title: string; version: number }>;
  } | null;
}

function buildClaimPrompt(ctx: NonNullable<ClaimResponse["task_context"]>): string {
  const { project: proj, task, linked_documents: docs } = ctx;
  const lines = [
    `Project: ${proj.name} (${proj.slug})`,
    `Task #${task.id}: ${task.title}`,
    `Branch: ${task.git_branch} (base: ${task.git_base_branch || proj.default_branch || "main"})`,
    "",
  ];
  if (task.description_md?.trim()) {
    lines.push("Description:", task.description_md.trim(), "");
  }
  if (task.acceptance_criteria_md?.trim()) {
    lines.push("Acceptance Criteria:", task.acceptance_criteria_md.trim(), "");
  }
  if (docs?.length) {
    lines.push("Linked Hub Documents (read via MCP read_document):");
    for (const d of docs) {
      lines.push(`- ${d.path} (v${d.version}): ${d.title}`);
    }
    lines.push("");
  }
  lines.push(
    `Workflow: Use AgentHub MCP get_task_context(project_slug='${proj.slug}', task_id=${task.id}), ` +
      `work on branch '${task.git_branch}', and report completion via complete_task_run.`
  );
  return lines.join("\n");
}

function readAutopilotStorage(projectSlug: string): { enabled: boolean; agentSlug: string } {
  if (!projectSlug) return { enabled: false, agentSlug: "" };
  try {
    const raw = localStorage.getItem(`agenthub_autopilot_${projectSlug}`);
    if (raw) {
      const p = JSON.parse(raw);
      return { enabled: Boolean(p.enabled), agentSlug: String(p.agentSlug || "") };
    }
  } catch {
    // Ignore
  }
  return { enabled: false, agentSlug: "" };
}

function writeAutopilotStorage(projectSlug: string, enabled: boolean, agentSlug: string): void {
  if (!projectSlug) return;
  localStorage.setItem(
    `agenthub_autopilot_${projectSlug}`,
    JSON.stringify({ enabled, agentSlug })
  );
}

function readJoinCodeFromPath(): string {
  const m = window.location.pathname.match(/^\/join\/([A-Za-z0-9-]+)\/?$/);
  return m ? m[1].toUpperCase() : "";
}

export function App() {
  const { t } = useI18n();
  const tauriMode = isTauri();
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [initialInviteCode] = useState(readJoinCodeFromPath);

  const [projects, setProjects] = useState<Project[]>([]);
  const [activeSlug, setActiveSlug] = useState<string>(() => {
    return localStorage.getItem("agenthub_active_project") || "";
  });
  const [tab, setTab] = useState<TabId>("tasks");
  const [wsOnline, setWsOnline] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  // Onboarding helper metrics
  const [myAgents, setMyAgents] = useState<AgentItem[]>([]);
  const [projectAgents, setProjectAgents] = useState<AgentItem[]>([]);
  const [projectTaskCount, setProjectTaskCount] = useState(0);
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(
    () => localStorage.getItem("agenthub_onboarding_dismissed") === "1"
  );

  // Persistent Autopilot state per project
  const [apEnabled, setApEnabled] = useState(false);
  const [apAgentSlug, setApAgentSlug] = useState("");
  const [apRunningRunId, setApRunningRunId] = useState<string | null>(null);
  const [apRunningTaskId, setApRunningTaskId] = useState<number | null>(null);
  const [apRunningTaskTitle, setApRunningTaskTitle] = useState<string | null>(null);
  const [apLogs, setApLogs] = useState<string[]>([]);
  const [apLastError, setApLastError] = useState("");
  const [apLastCheckedAt, setApLastCheckedAt] = useState<string | null>(null);
  const [apWaitingCount, setApWaitingCount] = useState(0);

  const apBusyRef = useRef(false);
  const apRunningRunIdRef = useRef<string | null>(null);
  const notifiedTaskIdsRef = useRef<Set<number>>(new Set());
  const apConfigRef = useRef<{ slug: string; enabled: boolean; agentSlug: string }>({
    slug: "",
    enabled: false,
    agentSlug: "",
  });

  useEffect(() => {
    apRunningRunIdRef.current = apRunningRunId;
  }, [apRunningRunId]);

  useEffect(() => {
    apConfigRef.current = { slug: activeSlug, enabled: apEnabled, agentSlug: apAgentSlug };
  }, [activeSlug, apEnabled, apAgentSlug]);

  // Desktop Host Server + Updater state
  const [hostStatus, setHostStatus] = useState<HostServerStatus | null>(null);
  const [hostTailscaleIp, setHostTailscaleIp] = useState<string | null>(null);
  const [updateCheck, setUpdateCheck] = useState<UpdateCheckResult | null>(null);

  // Pending dispatches
  const [pendingDispatches, setPendingDispatches] = useState<PendingDispatch[]>([]);
  const [activeModalDispatch, setActiveModalDispatch] = useState<PendingDispatch | null>(null);

  // Create project modal
  const [showNewProj, setShowNewProj] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [newProjSlug, setNewProjSlug] = useState("");
  const [newProjGit, setNewProjGit] = useState("");
  const [newProjVision, setNewProjVision] = useState("");

  // Join project modal (when already logged in)
  const [showJoinModal, setShowJoinModal] = useState(false);
  const [joinCodeInput, setJoinCodeInput] = useState("");

  const syncHostSidebar = useCallback(
    async (explicitStatus?: HostServerStatus) => {
      if (!tauriMode) return;
      try {
        const st = explicitStatus || (await getLocalServerStatus());
        setHostStatus(st);
        if (st.running) {
          const net = await getHostNetworkInfo(st.port);
          setHostTailscaleIp(net.tailscale_ip);
        } else {
          setHostTailscaleIp(null);
        }
      } catch {
        // Ignore
      }
    },
    [tauriMode]
  );

  const loadProjects = useCallback(async (preferredSlug?: string) => {
    const list = await apiRequest<Project[]>("/api/projects");
    setProjects(list);
    setActiveSlug((prev) => {
      const target = preferredSlug || prev;
      if (target && list.some((p) => p.slug === target)) {
        localStorage.setItem("agenthub_active_project", target);
        return target;
      }
      const first = list[0]?.slug || "";
      if (first) localStorage.setItem("agenthub_active_project", first);
      return first;
    });
  }, []);

  const loadPendingApprovals = useCallback(async () => {
    try {
      const pending = await apiRequest<PendingDispatch[]>("/api/tasks/pending-approvals");
      setPendingDispatches(pending);
    } catch {
      // Ignore
    }
  }, []);

  const bootstrapSession = useCallback(async () => {
    if (!getJwt()) {
      setAuthChecked(true);
      return;
    }
    try {
      const me = await apiRequest<User>("/api/auth/me");
      setUser(me);
      if (initialInviteCode) {
        try {
          const joined = await apiRequest<{ project_slug: string }>("/api/invites/redeem", {
            method: "POST",
            body: JSON.stringify({ code: initialInviteCode }),
          });
          window.history.replaceState({}, "", "/");
          await loadProjects(joined.project_slug);
        } catch {
          await loadProjects();
        }
      } else {
        await loadProjects();
      }
      await loadPendingApprovals();
    } catch {
      setJwt(null);
      setUser(null);
    } finally {
      setAuthChecked(true);
    }
  }, [initialInviteCode, loadPendingApprovals, loadProjects]);

  useEffect(() => {
    void bootstrapSession();
  }, [bootstrapSession]);

  useEffect(() => {
    if (!user || !tauriMode) return;
    void syncHostSidebar();
    const timer = window.setTimeout(() => {
      void checkGitHubUpdate()
        .then(setUpdateCheck)
        .catch(() => {});
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [user, tauriMode, syncHostSidebar]);

  const loadSummaryCounts = useCallback(async () => {
    if (!user) return;
    try {
      const mine = await apiRequest<AgentItem[]>("/api/agents");
      setMyAgents(mine);
      if (activeSlug) {
        const [pAgents, pTasks] = await Promise.all([
          apiRequest<AgentItem[]>(`/api/projects/${activeSlug}/agents`),
          apiRequest<TaskItem[]>(`/api/projects/${activeSlug}/tasks`),
        ]);
        setProjectAgents(pAgents);
        setProjectTaskCount(pTasks.length);
      } else {
        setProjectAgents([]);
        setProjectTaskCount(0);
      }
    } catch {
      // Ignore background count fetch errors
    }
  }, [user, activeSlug]);

  useEffect(() => {
    void loadSummaryCounts();
  }, [loadSummaryCounts, refreshTick]);

  // Restore saved Autopilot preference when switching project
  useEffect(() => {
    const saved = readAutopilotStorage(activeSlug);
    setApEnabled(saved.enabled);
    setApAgentSlug(saved.agentSlug);
    setApWaitingCount(0);
    setApLastError("");
    notifiedTaskIdsRef.current.clear();
  }, [activeSlug]);

  // Ensure default agentSlug is picked when project agents load
  useEffect(() => {
    if (!apAgentSlug && projectAgents.length > 0) {
      const preferred =
        projectAgents.find((a) => a.role === "worker")?.slug || projectAgents[0].slug;
      setApAgentSlug(preferred);
    }
  }, [apAgentSlug, projectAgents]);

  // Listen to runner stdout/stderr/exit when Autopilot launches local CLI
  useEffect(() => {
    if (!tauriMode) return;
    let unlog: (() => void) | undefined;
    let unexit: (() => void) | undefined;
    let cancelled = false;

    void tauriListen<{ run_id: string; stream: string; line: string }>(
      "runner-log",
      (payload) => {
        if (!payload || payload.run_id !== apRunningRunIdRef.current) return;
        const prefix = payload.stream === "stderr" ? "[err] " : "";
        setApLogs((prev) => [...prev.slice(-299), `${prefix}${payload.line}`]);
      }
    ).then((fn) => {
      if (cancelled) fn();
      else unlog = fn;
    });

    void tauriListen<{ run_id: string; exit_code: number | null }>(
      "runner-exit",
      (payload) => {
        if (!payload || payload.run_id !== apRunningRunIdRef.current) return;
        setApRunningRunId(null);
        setApRunningTaskId(null);
        setApRunningTaskTitle(null);
        setApLogs((prev) => [
          ...prev.slice(-299),
          `[autopilot] runner exited (${payload.exit_code ?? "?"})`,
        ]);
        setRefreshTick((n) => n + 1);
      }
    ).then((fn) => {
      if (cancelled) fn();
      else unexit = fn;
    });

    return () => {
      cancelled = true;
      unlog?.();
      unexit?.();
    };
  }, [tauriMode]);

  useEffect(() => {
    if (!user) return;
    const disconnect = connectUiWebSocket(
      (ev) => {
        if (ev.type === "task.dispatch_requested" && ev.payload) {
          const disp = ev.payload as unknown as PendingDispatch;
          const apCfg = apConfigRef.current;
          const isApHandling =
            apCfg.enabled &&
            apCfg.slug === disp.project_slug &&
            apCfg.agentSlug === disp.agent_slug &&
            tauriMode &&
            CLI_RUNNER_KINDS.has(disp.runner_kind);

          if (!isApHandling) {
            setPendingDispatches((prev) =>
              prev.some((x) => x.run_id === disp.run_id) ? prev : [disp, ...prev]
            );
            setActiveModalDispatch(disp);
            void sendDesktopNotification(
              `AgentHub: Task #${disp.task_id}`,
              `${disp.task_title} -> ${disp.agent_slug}`
            );
          } else {
            setPendingDispatches((prev) =>
              prev.some((x) => x.run_id === disp.run_id) ? prev : [disp, ...prev]
            );
            setRefreshTick((n) => n + 1);
          }
        } else if (
          ev.type.startsWith("task.") ||
          ev.type.startsWith("document.") ||
          ev.type.startsWith("message.") ||
          ev.type.startsWith("project.") ||
          ev.type.startsWith("agent.")
        ) {
          if (ev.type === "project.created" || ev.type === "project.updated") {
            void loadProjects();
          }
          setRefreshTick((n) => n + 1);
          void loadPendingApprovals();
        }
      },
      setWsOnline
    );
    return disconnect;
  }, [user, loadPendingApprovals, loadProjects, tauriMode]);

  const activeProject = projects.find((p) => p.slug === activeSlug) || null;
  const effectiveApAgent =
    projectAgents.find((a) => a.slug === apAgentSlug) || projectAgents[0] || null;

  const runAutopilotSweep = useCallback(async () => {
    if (!user || !activeProject || !apEnabled || !effectiveApAgent) return;
    if (apBusyRef.current) return;

    apBusyRef.current = true;
    try {
      setApLastCheckedAt(new Date().toLocaleTimeString());
      setApLastError("");

      let runnerCfg: { repoPath?: string; useWorktree?: boolean; cliOverride?: string } = {};
      if (tauriMode) {
        try {
          const raw = localStorage.getItem(`agenthub_runner_${activeProject.slug}`);
          if (raw) runnerCfg = JSON.parse(raw);
        } catch {
          // Ignore malformed config
        }
      }
      const cliOverride = String(runnerCfg.cliOverride || "").trim();
      const isCliMode =
        tauriMode &&
        (CLI_RUNNER_KINDS.has(effectiveApAgent.runner_kind) || Boolean(cliOverride));

      if (isCliMode) {
        if (apRunningRunIdRef.current) return;

        // 1. Pending dispatch targeted at this agent
        const matchingDisp = pendingDispatches.find(
          (d) =>
            d.project_slug === activeProject.slug &&
            d.agent_slug === effectiveApAgent.slug
        );
        if (matchingDisp) {
          await apiRequest(
            `/api/projects/${activeProject.slug}/runs/${matchingDisp.run_id}/approve`,
            {
              method: "POST",
              body: JSON.stringify({
                mode: "approved",
                edited_instructions_md: matchingDisp.instructions_md,
              }),
            }
          );
          let workDir = runnerCfg.repoPath || "";
          if (workDir && runnerCfg.useWorktree !== false && matchingDisp.git_branch) {
            workDir = await tauriInvoke<string>("prepare_task_worktree", {
              repoPath: workDir,
              branch: matchingDisp.git_branch,
              baseBranch: matchingDisp.git_base_branch || activeProject.default_branch || "main",
              taskId: matchingDisp.task_id,
            });
          }
          const runId = await tauriInvoke<string>("launch_local_agent", {
            runId: matchingDisp.run_id,
            runnerKind: matchingDisp.runner_kind,
            binaryOverride: cliOverride || null,
            workDir: workDir || ".",
            prompt: matchingDisp.instructions_md,
            hubUrl: getHubUrl(),
          });
          setPendingDispatches((prev) => prev.filter((x) => x.run_id !== matchingDisp.run_id));
          setApRunningRunId(runId);
          setApRunningTaskId(matchingDisp.task_id);
          setApRunningTaskTitle(matchingDisp.task_title);
          setApLogs((prev) => [
            ...prev.slice(-200),
            `[autopilot] launched dispatched task #${matchingDisp.task_id}: ${matchingDisp.task_title}`,
          ]);
          setRefreshTick((n) => n + 1);
          return;
        }

        // 2. Claim next unblocked ready task for this agent
        const claimRes = await apiRequest<ClaimResponse>(
          `/api/projects/${activeProject.slug}/tasks/claim`,
          {
            method: "POST",
            body: JSON.stringify({
              agent_slug: effectiveApAgent.slug,
              capabilities: effectiveApAgent.capabilities || [],
            }),
          }
        );
        if (claimRes.claimed && claimRes.task_context) {
          const ctx = claimRes.task_context;
          const runId = ctx.run_id || `claim-${ctx.task.id}-${Date.now()}`;
          let workDir = runnerCfg.repoPath || "";
          if (workDir && runnerCfg.useWorktree !== false && ctx.task.git_branch) {
            workDir = await tauriInvoke<string>("prepare_task_worktree", {
              repoPath: workDir,
              branch: ctx.task.git_branch,
              baseBranch: ctx.task.git_base_branch || activeProject.default_branch || "main",
              taskId: ctx.task.id,
            });
          }
          const prompt = buildClaimPrompt(ctx);
          const startedId = await tauriInvoke<string>("launch_local_agent", {
            runId,
            runnerKind: effectiveApAgent.runner_kind,
            binaryOverride: cliOverride || null,
            workDir: workDir || ".",
            prompt,
            hubUrl: getHubUrl(),
          });
          setApRunningRunId(startedId);
          setApRunningTaskId(ctx.task.id);
          setApRunningTaskTitle(ctx.task.title);
          setApLogs((prev) => [
            ...prev.slice(-200),
            `[autopilot] claimed task #${ctx.task.id}: ${ctx.task.title}`,
          ]);
          setRefreshTick((n) => n + 1);
        }
      } else {
        // IDE / GUI agent watch helper: track waiting tasks + notify once per new task ID
        const allTasks = await apiRequest<TaskItem[]>(`/api/projects/${activeProject.slug}/tasks`);
        const waiting = allTasks.filter(
          (tk) =>
            (tk.status === "ready" &&
              tk.is_unblocked &&
              (!tk.assigned_agent_slug || tk.assigned_agent_slug === effectiveApAgent.slug)) ||
            (tk.status === "dispatched" && tk.assigned_agent_slug === effectiveApAgent.slug)
        );
        setApWaitingCount(waiting.length);
        for (const tk of waiting) {
          if (!notifiedTaskIdsRef.current.has(tk.id)) {
            notifiedTaskIdsRef.current.add(tk.id);
            void sendDesktopNotification(
              `AgentHub: #${tk.id} -> ${effectiveApAgent.slug}`,
              tk.title
            );
          }
        }
      }
    } catch (err) {
      setApLastError(err instanceof Error ? err.message : "Autopilot sweep failed");
    } finally {
      apBusyRef.current = false;
    }
  }, [user, activeProject, apEnabled, effectiveApAgent, tauriMode, pendingDispatches]);

  useEffect(() => {
    if (!apEnabled || !activeProject || !effectiveApAgent) return;
    void runAutopilotSweep();
  }, [apEnabled, activeProject?.slug, effectiveApAgent?.slug, refreshTick, pendingDispatches.length, runAutopilotSweep]);

  useEffect(() => {
    if (!apEnabled || !activeProject || !effectiveApAgent) return;
    const interval = window.setInterval(() => {
      void runAutopilotSweep();
    }, 12000);
    return () => window.clearInterval(interval);
  }, [apEnabled, activeProject?.slug, effectiveApAgent?.slug, runAutopilotSweep]);

  const handleToggleAutopilot = (enabled: boolean) => {
    if (!activeProject) return;
    const slug = effectiveApAgent?.slug || apAgentSlug;
    setApEnabled(enabled);
    writeAutopilotStorage(activeProject.slug, enabled, slug);
    if (!enabled) {
      setApWaitingCount(0);
    }
  };

  const handleChangeAutopilotAgent = (slug: string) => {
    if (!activeProject) return;
    setApAgentSlug(slug);
    notifiedTaskIdsRef.current.clear();
    writeAutopilotStorage(activeProject.slug, apEnabled, slug);
  };

  const handleStopAutopilotRun = async () => {
    if (!apRunningRunId) return;
    try {
      await tauriInvoke("stop_local_agent", { runId: apRunningRunId });
      setApLogs((prev) => [...prev.slice(-200), "[autopilot] stop signal sent"]);
      setApRunningRunId(null);
      setApRunningTaskId(null);
      setApRunningTaskTitle(null);
    } catch (err) {
      setApLastError(err instanceof Error ? err.message : "Failed to stop runner");
    }
  };

  const handleSignOut = () => {
    setJwt(null);
    setUser(null);
    setProjects([]);
    setPendingDispatches([]);
    setApEnabled(false);
    setApRunningRunId(null);
    setApRunningTaskId(null);
    setApRunningTaskTitle(null);
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjName.trim()) return;
    const created = await apiRequest<Project>("/api/projects", {
      method: "POST",
      body: JSON.stringify({
        name: newProjName.trim(),
        slug: newProjSlug.trim() || null,
        git_remote_url: newProjGit.trim(),
        vision_md: newProjVision,
      }),
    });
    setNewProjName("");
    setNewProjSlug("");
    setNewProjGit("");
    setNewProjVision("");
    setShowNewProj(false);
    await loadProjects(created.slug);
    setTab("tasks");
  };

  const handleJoinProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCodeInput.trim()) return;
    const res = await apiRequest<{ project_slug: string }>("/api/invites/redeem", {
      method: "POST",
      body: JSON.stringify({ code: joinCodeInput.trim() }),
    });
    setJoinCodeInput("");
    setShowJoinModal(false);
    await loadProjects(res.project_slug);
  };

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0C0D10] font-mono text-xs text-[#9A9FA8]">
        {t.common.loading}
      </div>
    );
  }

  if (!user) {
    return (
      <AuthPage
        initialInviteCode={initialInviteCode}
        onAuthenticated={async (loggedInUser, joinedSlug) => {
          setUser(loggedInUser);
          if (initialInviteCode) {
            window.history.replaceState({}, "", "/");
          }
          await loadProjects(joinedSlug);
          await loadPendingApprovals();
        }}
      />
    );
  }

  let remoteHostLabel = "";
  try {
    const parsedUrl = new URL(getHubUrl());
    const h = parsedUrl.hostname;
    if (h !== "127.0.0.1" && h !== "localhost" && h !== "0.0.0.0" && h !== "::1") {
      remoteHostLabel = h;
    }
  } catch {
    // Ignore invalid URL
  }

  const navItems: { id: TabId; label: string; icon: typeof LayoutDashboard; needsProject?: boolean }[] =
    [
      { id: "tasks", label: t.nav.tasks, icon: CheckSquare, needsProject: true },
      { id: "overview", label: t.nav.overview, icon: LayoutDashboard, needsProject: true },
      { id: "knowledge", label: t.nav.knowledge, icon: FileText, needsProject: true },
      { id: "agents", label: t.nav.agents, icon: Bot },
      { id: "access", label: t.nav.access, icon: Shield, needsProject: true },
    ];

  const utilityNavItems: { id: TabId; label: string; icon: typeof LayoutDashboard }[] = [
    { id: "settings", label: t.nav.settings, icon: Settings },
    { id: "guide", label: t.nav.guide, icon: BookOpen },
  ];

  const showOnboarding =
    !onboardingDismissed && (!activeProject || myAgents.length === 0 || projectTaskCount === 0);

  const autopilotStateObj: AutopilotState = {
    enabled: apEnabled,
    agentSlug: effectiveApAgent?.slug || apAgentSlug,
    runningRunId: apRunningRunId,
    runningTaskId: apRunningTaskId,
    runningTaskTitle: apRunningTaskTitle,
    logs: apLogs,
    lastError: apLastError,
    lastCheckedAt: apLastCheckedAt,
    waitingTasksCount: apWaitingCount,
  };

  return (
    <div className="flex h-screen overflow-hidden bg-[#0C0D10] text-[#EDEDEF]">
      <aside className="flex w-[220px] shrink-0 flex-col border-r border-[#262A33] bg-[#121418]">
        <div className="border-b border-[#262A33] px-3.5 py-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <img src="/logo.svg" alt="AH" className="h-5 w-5 border border-[#262A33]" />
              <span className="font-mono text-xs font-semibold uppercase tracking-widest text-[#EDEDEF]">
                {t.appName}
              </span>
            </div>
            <span
              title={wsOnline ? t.common.connected : t.common.disconnected}
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: wsOnline ? "#3D9970" : "#656B76" }}
            />
          </div>
          <div className="mt-2.5 space-y-1.5">
            <DarkSelect
              value={activeSlug}
              onChange={(next) => {
                setActiveSlug(next);
                localStorage.setItem("agenthub_active_project", next);
              }}
              placeholder={t.common.noProjects}
              options={projects.map((p) => ({ value: p.slug, label: p.name }))}
              className="w-full"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setShowNewProj(true)}
                className="inline-flex items-center justify-center gap-1 border border-[#262A33] bg-[#191C22] py-1 text-[11px] text-[#EDEDEF] hover:border-[#3A404D] cursor-pointer"
              >
                <FolderPlus className="h-3 w-3" strokeWidth={1.5} />
                {t.common.create}
              </button>
              <button
                type="button"
                onClick={() => setShowJoinModal(true)}
                className="border border-[#262A33] bg-[#191C22] py-1 text-[11px] text-[#9A9FA8] hover:border-[#3A404D] hover:text-[#EDEDEF] cursor-pointer"
              >
                {t.common.joinProject}
              </button>
            </div>
          </div>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto p-2">
          {navItems.map((item) => {
            const disabled = Boolean(item.needsProject && !activeProject);
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={disabled}
                onClick={() => setTab(item.id)}
                className={`flex w-full items-center gap-2.5 px-2.5 py-1.5 text-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  active
                    ? "bg-[#191C22] text-[#EDEDEF] font-medium border border-[#262A33]"
                    : "text-[#9A9FA8] border border-transparent hover:text-[#EDEDEF] hover:bg-[#191C22]/50"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="space-y-0.5 border-t border-[#262A33] p-2">
          {utilityNavItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex w-full items-center gap-2.5 px-2.5 py-1.5 text-xs cursor-pointer ${
                  active
                    ? "bg-[#191C22] text-[#EDEDEF] font-medium border border-[#262A33]"
                    : "text-[#9A9FA8] border border-transparent hover:text-[#EDEDEF] hover:bg-[#191C22]/50"
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {(tauriMode || updateCheck?.has_update) && (
          <div className="space-y-1.5 border-t border-[#262A33] p-2">
            {tauriMode && (
              <button
                type="button"
                onClick={() => setTab("settings")}
                title={
                  hostStatus?.running && hostTailscaleIp
                    ? `Tailscale: ${hostTailscaleIp}`
                    : getHubUrl()
                }
                className="flex w-full items-center justify-between border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-[11px] hover:border-[#3A404D] cursor-pointer"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5 text-[#EDEDEF]">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor: hostStatus?.running
                        ? "#3D9970"
                        : remoteHostLabel
                        ? wsOnline
                          ? "#3D9970"
                          : "#656B76"
                        : "#656B76",
                    }}
                  />
                  <span className="truncate">
                    {hostStatus?.running
                      ? `${t.host.sidebarRunning} :${hostStatus.port}`
                      : remoteHostLabel
                      ? `${t.host.sidebarClient} · ${remoteHostLabel}`
                      : t.host.sidebarOff}
                  </span>
                </span>
                {hostStatus?.running && hostTailscaleIp && (
                  <span className="truncate pl-1 text-[10px] text-[#9A9FA8]">
                    {hostTailscaleIp}
                  </span>
                )}
              </button>
            )}

            {updateCheck?.has_update && (
              <button
                type="button"
                onClick={() => setTab("settings")}
                className="flex w-full items-center justify-between border border-[#EDEDEF] bg-[#191C22] px-2.5 py-1.5 font-mono text-[11px] text-[#EDEDEF] hover:bg-[#262A33] cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <ArrowUpCircle className="h-3.5 w-3.5" strokeWidth={1.5} />
                  {t.updater.sidebarBadge}
                </span>
                <span>v{updateCheck.latest_version}</span>
              </button>
            )}
          </div>
        )}

        {pendingDispatches.length > 0 && (
          <div className="border-t border-[#262A33] p-2">
            <button
              type="button"
              onClick={() => setActiveModalDispatch(pendingDispatches[0])}
              className="flex w-full items-center justify-between border border-[#B8862D] bg-[#191C22] px-2.5 py-1.5 text-xs text-[#EDEDEF] cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Bell className="h-3.5 w-3.5 text-[#B8862D]" strokeWidth={1.5} />
                {t.tasks.pendingApprovals}
              </span>
              <span className="font-mono text-[11px] text-[#B8862D]">
                {pendingDispatches.length}
              </span>
            </button>
          </div>
        )}

        <div className="flex items-center justify-between border-t border-[#262A33] px-3 py-2.5 text-xs">
          <div className="min-w-0">
            <div className="truncate font-medium text-[#EDEDEF]">{user.display_name}</div>
            <div className="truncate font-mono text-[11px] text-[#656B76]">@{user.username}</div>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            title={t.common.signOut}
            className="p-1 text-[#656B76] hover:text-[#EDEDEF] cursor-pointer"
          >
            <LogOut className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-11 shrink-0 items-center justify-between border-b border-[#262A33] bg-[#0C0D10] px-5">
          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold text-[#EDEDEF]">
              {[...navItems, ...utilityNavItems].find((n) => n.id === tab)?.label}
            </span>
            {activeProject && (
              <span className="border border-[#262A33] bg-[#121418] px-2 py-0.5 font-mono text-[11px] text-[#9A9FA8]">
                {activeProject.slug}
              </span>
            )}
          </div>
        </header>

        {showOnboarding && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262A33] bg-[#121418] px-5 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-mono text-[11px] uppercase tracking-wider text-[#9A9FA8]">
                {t.onboarding.title}:
              </span>
              <button
                type="button"
                onClick={() => setShowNewProj(true)}
                className={`inline-flex items-center gap-1.5 border px-2 py-0.5 cursor-pointer ${
                  activeProject
                    ? "border-[#3D9970] bg-[#0C0D10] text-[#3D9970]"
                    : "border-[#262A33] bg-[#191C22] text-[#EDEDEF] hover:border-[#3A404D]"
                }`}
              >
                {activeProject && <Check className="h-3 w-3" strokeWidth={2} />}
                {t.onboarding.stepProject}
              </button>
              <button
                type="button"
                onClick={() => setTab("agents")}
                className={`inline-flex items-center gap-1.5 border px-2 py-0.5 cursor-pointer ${
                  myAgents.length > 0
                    ? "border-[#3D9970] bg-[#0C0D10] text-[#3D9970]"
                    : "border-[#262A33] bg-[#191C22] text-[#EDEDEF] hover:border-[#3A404D]"
                }`}
              >
                {myAgents.length > 0 && <Check className="h-3 w-3" strokeWidth={2} />}
                {t.onboarding.stepAgent}
              </button>
              <button
                type="button"
                disabled={!activeProject}
                onClick={() => setTab("tasks")}
                className={`inline-flex items-center gap-1.5 border px-2 py-0.5 cursor-pointer disabled:opacity-40 ${
                  projectTaskCount > 0
                    ? "border-[#3D9970] bg-[#0C0D10] text-[#3D9970]"
                    : "border-[#262A33] bg-[#191C22] text-[#EDEDEF] hover:border-[#3A404D]"
                }`}
              >
                {projectTaskCount > 0 && <Check className="h-3 w-3" strokeWidth={2} />}
                {t.onboarding.stepTask}
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setOnboardingDismissed(true);
                localStorage.setItem("agenthub_onboarding_dismissed", "1");
              }}
              className="p-0.5 text-[#656B76] hover:text-[#EDEDEF] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-5">
          {tab === "overview" && activeProject && (
            <OverviewPage
              project={activeProject}
              refreshTick={refreshTick}
              onProjectUpdated={() => void loadProjects(activeProject.slug)}
            />
          )}
          {tab === "knowledge" && activeProject && (
            <KnowledgePage project={activeProject} refreshTick={refreshTick} />
          )}
          {tab === "tasks" && activeProject && (
            <TasksPage
              project={activeProject}
              refreshTick={refreshTick}
              autopilotState={autopilotStateObj}
              onToggleAutopilot={handleToggleAutopilot}
              onChangeAutopilotAgent={handleChangeAutopilotAgent}
              onStopAutopilotRun={() => void handleStopAutopilotRun()}
              onGoToAgents={() => setTab("agents")}
              onTasksChanged={() => void loadSummaryCounts()}
            />
          )}
          {tab === "agents" && (
            <AgentsPage
              project={activeProject}
              refreshTick={refreshTick}
              onAgentsUpdated={() => void loadSummaryCounts()}
            />
          )}
          {tab === "access" && activeProject && (
            <AccessPage
              project={activeProject}
              onProjectJoined={() => void loadProjects()}
            />
          )}
          {tab === "guide" && <GuidePage />}
          {tab === "settings" && (
            <SettingsPage
              project={activeProject}
              initialUpdateCheck={updateCheck}
              onUpdateChecked={setUpdateCheck}
              onHostStatusChanged={(st) => void syncHostSidebar(st)}
              onServerUrlChanged={() => void bootstrapSession()}
              onSelfDeleted={handleSignOut}
            />
          )}
          {!activeProject && tab !== "agents" && tab !== "guide" && tab !== "settings" && (
            <div className="border border-[#262A33] bg-[#121418] p-8 text-center space-y-3">
              <div className="text-xs text-[#9A9FA8]">{t.common.noProjects}</div>
              <div className="flex justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowNewProj(true)}
                  className="bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] cursor-pointer"
                >
                  {t.common.createProject}
                </button>
                <button
                  type="button"
                  onClick={() => setShowJoinModal(true)}
                  className="border border-[#262A33] bg-[#191C22] px-3 py-1.5 text-xs text-[#EDEDEF] cursor-pointer"
                >
                  {t.common.joinProject}
                </button>
              </div>
            </div>
          )}
        </div>
      </main>

      {activeModalDispatch && (
        <DispatchApprovalModal
          dispatch={activeModalDispatch}
          onClose={() => setActiveModalDispatch(null)}
          onResolved={(runId) => {
            setPendingDispatches((prev) => prev.filter((x) => x.run_id !== runId));
            setActiveModalDispatch(null);
            setRefreshTick((n) => n + 1);
          }}
        />
      )}

      {showNewProj && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4">
          <form
            onSubmit={handleCreateProject}
            className="w-full max-w-md border border-[#3A404D] bg-[#121418] p-5 space-y-3"
          >
            <div className="flex items-center justify-between border-b border-[#262A33] pb-2">
              <span className="text-sm font-semibold text-[#EDEDEF]">
                {t.common.createProject}
              </span>
              <button type="button" onClick={() => setShowNewProj(false)} className="cursor-pointer">
                <X className="h-4 w-4 text-[#9A9FA8]" strokeWidth={1.5} />
              </button>
            </div>
            <input
              type="text"
              required
              value={newProjName}
              onChange={(e) => setNewProjName(e.target.value)}
              placeholder="Project Name"
              className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF]"
            />
            <input
              type="text"
              value={newProjSlug}
              onChange={(e) => setNewProjSlug(e.target.value)}
              placeholder="slug (optional, e.g. my-app)"
              className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF]"
            />
            <input
              type="text"
              value={newProjGit}
              onChange={(e) => setNewProjGit(e.target.value)}
              placeholder="Git remote URL (optional)"
              className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF]"
            />
            <textarea
              rows={4}
              value={newProjVision}
              onChange={(e) => setNewProjVision(e.target.value)}
              placeholder="Project vision / idea (Markdown)"
              className="w-full border border-[#262A33] bg-[#0C0D10] p-2 font-mono text-xs text-[#EDEDEF]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewProj(false)}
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

      {showJoinModal && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4">
          <form
            onSubmit={handleJoinProject}
            className="w-full max-w-sm border border-[#3A404D] bg-[#121418] p-5 space-y-3"
          >
            <div className="flex items-center justify-between border-b border-[#262A33] pb-2">
              <span className="text-sm font-semibold text-[#EDEDEF]">{t.common.joinProject}</span>
              <button
                type="button"
                onClick={() => setShowJoinModal(false)}
                className="cursor-pointer"
              >
                <X className="h-4 w-4 text-[#9A9FA8]" strokeWidth={1.5} />
              </button>
            </div>
            <input
              type="text"
              required
              value={joinCodeInput}
              onChange={(e) => setJoinCodeInput(e.target.value)}
              placeholder="AH-XXXX-XXXX"
              className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs uppercase text-[#EDEDEF]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowJoinModal(false)}
                className="border border-[#262A33] bg-[#191C22] px-3 py-1.5 text-xs text-[#9A9FA8] cursor-pointer"
              >
                {t.common.cancel}
              </button>
              <button
                type="submit"
                className="bg-[#EDEDEF] px-4 py-1.5 text-xs font-semibold text-[#0C0D10] cursor-pointer"
              >
                {t.access.redeemBtn}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export default App;
