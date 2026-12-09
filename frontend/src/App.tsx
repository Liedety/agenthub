import { useCallback, useEffect, useState } from "react";
import {
  ArrowUpCircle,
  Bell,
  BookOpen,
  Bot,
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
import type { PendingDispatch, Project, User } from "./api/types";
import { connectUiWebSocket } from "./api/ws";
import { DispatchApprovalModal } from "./components/DispatchApprovalModal";
import { useI18n } from "./i18n";
import {
  checkGitHubUpdate,
  getHostNetworkInfo,
  getLocalServerStatus,
  type HostServerStatus,
  isTauri,
  sendDesktopNotification,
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
  const [tab, setTab] = useState<TabId>("overview");
  const [wsOnline, setWsOnline] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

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

  useEffect(() => {
    if (!user) return;
    const disconnect = connectUiWebSocket(
      (ev) => {
        if (ev.type === "task.dispatch_requested" && ev.payload) {
          const disp = ev.payload as unknown as PendingDispatch;
          setPendingDispatches((prev) =>
            prev.some((x) => x.run_id === disp.run_id) ? prev : [disp, ...prev]
          );
          setActiveModalDispatch(disp);
          void sendDesktopNotification(
            `AgentHub: Task #${disp.task_id}`,
            `${disp.task_title} -> ${disp.agent_slug}`
          );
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
  }, [user, loadPendingApprovals]);

  const handleSignOut = () => {
    setJwt(null);
    setUser(null);
    setProjects([]);
    setPendingDispatches([]);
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
    setTab("overview");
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

  const activeProject = projects.find((p) => p.slug === activeSlug) || null;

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
      { id: "overview", label: t.nav.overview, icon: LayoutDashboard, needsProject: true },
      { id: "knowledge", label: t.nav.knowledge, icon: FileText, needsProject: true },
      { id: "tasks", label: t.nav.tasks, icon: CheckSquare, needsProject: true },
      { id: "agents", label: t.nav.agents, icon: Bot },
      { id: "access", label: t.nav.access, icon: Shield, needsProject: true },
      { id: "guide", label: t.nav.guide, icon: BookOpen },
      { id: "settings", label: t.nav.settings, icon: Settings },
    ];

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
            <select
              value={activeSlug}
              onChange={(e) => {
                setActiveSlug(e.target.value);
                localStorage.setItem("agenthub_active_project", e.target.value);
              }}
              className="w-full border border-[#262A33] bg-[#0C0D10] px-2 py-1.5 text-xs text-[#EDEDEF]"
            >
              {projects.length === 0 && <option value="">{t.common.noProjects}</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.slug}>
                  {p.name}
                </option>
              ))}
            </select>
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
              {navItems.find((n) => n.id === tab)?.label}
            </span>
            {activeProject && (
              <span className="border border-[#262A33] bg-[#121418] px-2 py-0.5 font-mono text-[11px] text-[#9A9FA8]">
                {activeProject.slug}
              </span>
            )}
          </div>
        </header>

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
            <TasksPage project={activeProject} refreshTick={refreshTick} />
          )}
          {tab === "agents" && <AgentsPage project={activeProject} refreshTick={refreshTick} />}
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
