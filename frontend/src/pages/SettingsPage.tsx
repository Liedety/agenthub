import { useEffect, useState } from "react";
import { getHubUrl, setHubUrl } from "../api/client";
import type { Project } from "../api/types";
import { AccountsPanel } from "../components/AccountsPanel";
import { HostServerPanel } from "../components/HostServerPanel";
import { UpdatePanel } from "../components/UpdatePanel";
import { useI18n } from "../i18n";
import {
  cloneGitRepo,
  type HostServerStatus,
  isTauri,
  openLocalFolder,
  pickFolder,
  tauriInvoke,
  type UpdateCheckResult,
} from "../lib/platform";

interface Props {
  project: Project | null;
  initialUpdateCheck?: UpdateCheckResult | null;
  onUpdateChecked?: (res: UpdateCheckResult) => void;
  onHostStatusChanged?: (st: HostServerStatus) => void;
  onServerUrlChanged: () => void;
  onSelfDeleted: () => void;
}

type SettingsTab = "server" | "accounts" | "runner" | "updates";

export function SettingsPage({
  project,
  initialUpdateCheck = null,
  onUpdateChecked,
  onHostStatusChanged,
  onServerUrlChanged,
  onSelfDeleted,
}: Props) {
  const { lang, setLang, t } = useI18n();
  const [subTab, setSubTab] = useState<SettingsTab>("server");
  const [urlInput, setUrlInput] = useState(getHubUrl());
  const [urlSaved, setUrlSaved] = useState(false);

  // Per-project desktop runner config
  const [repoPath, setRepoPath] = useState("");
  const [useWorktree, setUseWorktree] = useState(true);
  const [cliOverride, setCliOverride] = useState("");
  const [runnerSaved, setRunnerSaved] = useState(false);
  const [runnerMsg, setRunnerMsg] = useState("");
  const [gitMsg, setGitMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [cloning, setCloning] = useState(false);
  const tauriMode = isTauri();

  useEffect(() => {
    setGitMsg(null);
    setRunnerMsg("");
    if (!project) return;
    const raw = localStorage.getItem(`agenthub_runner_${project.slug}`);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        setRepoPath(parsed.repoPath || "");
        setUseWorktree(parsed.useWorktree !== false);
        setCliOverride(parsed.cliOverride || "");
      } catch {
        // Ignore
      }
    } else {
      setRepoPath("");
      setUseWorktree(true);
      setCliOverride("");
    }
  }, [project?.slug]);

  const handleSaveUrl = (e: React.FormEvent) => {
    e.preventDefault();
    setHubUrl(urlInput);
    setUrlSaved(true);
    window.setTimeout(() => setUrlSaved(false), 1500);
    onServerUrlChanged();
  };

  const handleSaveRunner = (e: React.FormEvent) => {
    e.preventDefault();
    if (!project) return;
    localStorage.setItem(
      `agenthub_runner_${project.slug}`,
      JSON.stringify({ repoPath: repoPath.trim(), useWorktree, cliOverride: cliOverride.trim() })
    );
    setRunnerSaved(true);
    setRunnerMsg(t.settings.runnerSaved);
    window.setTimeout(() => {
      setRunnerSaved(false);
      setRunnerMsg("");
    }, 2000);
  };

  const handleVerifyRepo = async () => {
    if (!tauriMode || !repoPath.trim()) return;
    setGitMsg(null);
    try {
      const branch = await tauriInvoke<string>("check_git_repo", { repoPath: repoPath.trim() });
      setGitMsg({ ok: true, text: `${t.settings.gitOkBranch}: ${branch}` });
    } catch (err) {
      setGitMsg({ ok: false, text: err instanceof Error ? err.message : "Git check failed" });
    }
  };

  const handleBrowseRepo = async () => {
    if (!tauriMode) return;
    setGitMsg(null);
    try {
      const picked = await pickFolder(repoPath.trim() || undefined);
      if (picked) {
        setRepoPath(picked);
      }
    } catch (err) {
      setGitMsg({ ok: false, text: err instanceof Error ? err.message : "Folder picker failed" });
    }
  };

  const handleOpenFolder = async () => {
    if (!tauriMode || !repoPath.trim()) return;
    try {
      await openLocalFolder(repoPath.trim());
    } catch (err) {
      setGitMsg({ ok: false, text: err instanceof Error ? err.message : "Failed to open folder" });
    }
  };

  const handleCloneFromProject = async () => {
    if (!tauriMode || !project?.git_remote_url) return;
    setGitMsg(null);
    setCloning(true);
    try {
      const parentDir = await pickFolder(repoPath.trim() || undefined);
      if (!parentDir) return;
      const clonedPath = await cloneGitRepo(project.git_remote_url, parentDir, project.slug);
      setRepoPath(clonedPath);
      localStorage.setItem(
        `agenthub_runner_${project.slug}`,
        JSON.stringify({ repoPath: clonedPath, useWorktree, cliOverride: cliOverride.trim() })
      );
      setGitMsg({ ok: true, text: `${t.overview.clonedTo}: ${clonedPath}` });
    } catch (err) {
      setGitMsg({ ok: false, text: err instanceof Error ? err.message : "Git clone failed" });
    } finally {
      setCloning(false);
    }
  };

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: "server", label: t.settings.tabServer },
    { id: "accounts", label: t.settings.tabAccounts },
    { id: "runner", label: t.settings.tabRunner },
    { id: "updates", label: t.settings.tabUpdates },
  ];

  return (
    <div className="max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262A33] pb-2">
        <div className="flex flex-wrap gap-1">
          {tabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              onClick={() => setSubTab(tb.id)}
              className={`border px-3 py-1.5 text-xs cursor-pointer ${
                subTab === tb.id
                  ? "border-[#EDEDEF] bg-[#EDEDEF] font-semibold text-[#0C0D10]"
                  : "border-[#262A33] bg-[#121418] text-[#9A9FA8] hover:text-[#EDEDEF]"
              }`}
            >
              {tb.label}
            </button>
          ))}
        </div>

        <div className="flex border border-[#262A33]">
          <button
            type="button"
            onClick={() => setLang("en")}
            className={`px-2 py-1 font-mono text-[11px] cursor-pointer ${
              lang === "en" ? "bg-[#EDEDEF] text-[#0C0D10]" : "bg-[#191C22] text-[#9A9FA8]"
            }`}
          >
            EN
          </button>
          <button
            type="button"
            onClick={() => setLang("ru")}
            className={`px-2 py-1 font-mono text-[11px] cursor-pointer ${
              lang === "ru" ? "bg-[#EDEDEF] text-[#0C0D10]" : "bg-[#191C22] text-[#9A9FA8]"
            }`}
          >
            RU
          </button>
        </div>
      </div>

      {subTab === "server" && (
        <HostServerPanel
          onServerStarted={(localUrl) => {
            setUrlInput(localUrl);
            setHubUrl(localUrl);
            onServerUrlChanged();
          }}
          onStatusChanged={onHostStatusChanged}
        />
      )}

      {subTab === "accounts" && <AccountsPanel onSelfDeleted={onSelfDeleted} />}

      {subTab === "updates" && (
        <UpdatePanel initialCheck={initialUpdateCheck} onUpdateChecked={onUpdateChecked} />
      )}

      {subTab === "runner" && (
        <div className="space-y-4">
          <form
            onSubmit={handleSaveUrl}
            className="border border-[#262A33] bg-[#121418] p-4 space-y-3"
          >
            <div className="text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
              {t.settings.hubConnection}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                className="flex-1 border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF]"
              />
              <button
                type="submit"
                className="bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] cursor-pointer"
              >
                {urlSaved ? t.common.saved : t.settings.saveUrl}
              </button>
            </div>
          </form>

          <form
            onSubmit={handleSaveRunner}
            className="border border-[#262A33] bg-[#121418] p-4 space-y-3"
          >
            <div className="text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
              {t.settings.runnerTitle}
            </div>
            {!tauriMode && (
              <div className="border border-[#262A33] bg-[#0C0D10] p-3 text-xs text-[#9A9FA8]">
                {t.settings.runnerWebNote}
              </div>
            )}
            {project && (
              <>
                <div>
                  <label className="mb-1 block text-[11px] text-[#9A9FA8]">
                    {t.settings.repoPath} ({project.slug})
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={repoPath}
                      onChange={(e) => setRepoPath(e.target.value)}
                      placeholder="/home/user/projects/my-repo"
                      className="min-w-[200px] flex-1 border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF]"
                    />
                    {tauriMode && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleBrowseRepo()}
                          className="border border-[#262A33] bg-[#191C22] px-2.5 py-1.5 text-xs text-[#EDEDEF] hover:border-[#3A404D] cursor-pointer"
                        >
                          {t.common.browse}
                        </button>
                        <button
                          type="button"
                          disabled={!repoPath.trim()}
                          onClick={() => void handleVerifyRepo()}
                          className="border border-[#262A33] bg-[#191C22] px-2.5 py-1.5 text-xs text-[#EDEDEF] hover:border-[#3A404D] disabled:opacity-50 cursor-pointer"
                        >
                          {t.settings.verifyGit}
                        </button>
                        {repoPath.trim() && (
                          <button
                            type="button"
                            onClick={() => void handleOpenFolder()}
                            className="border border-[#262A33] bg-[#191C22] px-2.5 py-1.5 text-xs text-[#9A9FA8] hover:text-[#EDEDEF] cursor-pointer"
                          >
                            {t.common.openFolder}
                          </button>
                        )}
                        {project.git_remote_url && (
                          <button
                            type="button"
                            disabled={cloning}
                            onClick={() => void handleCloneFromProject()}
                            className="border border-[#262A33] bg-[#191C22] px-2.5 py-1.5 text-xs text-[#EDEDEF] hover:border-[#3A404D] disabled:opacity-50 cursor-pointer"
                          >
                            {cloning ? t.overview.cloning : t.settings.cloneFromProject}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  {gitMsg && (
                    <div
                      className={`mt-2 border px-2.5 py-1.5 font-mono text-[11px] ${
                        gitMsg.ok
                          ? "border-[#3D9970] bg-[#0C0D10] text-[#3D9970]"
                          : "border-[#B84A4A] bg-[#0C0D10] text-[#B84A4A]"
                      }`}
                    >
                      {gitMsg.text}
                    </div>
                  )}
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-[#EDEDEF] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useWorktree}
                    onChange={(e) => setUseWorktree(e.target.checked)}
                  />
                  <span>{t.settings.useWorktree}</span>
                </label>

                <div>
                  <label className="mb-1 block text-[11px] text-[#9A9FA8]">
                    {t.settings.cliOverride}
                  </label>
                  <input
                    type="text"
                    value={cliOverride}
                    onChange={(e) => setCliOverride(e.target.value)}
                    placeholder="opencode / claude / codex / gemini"
                    className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="submit"
                    className="bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] cursor-pointer"
                  >
                    {runnerSaved ? t.common.saved : t.settings.saveRunner}
                  </button>
                  {runnerMsg && <span className="text-xs text-[#3D9970]">{runnerMsg}</span>}
                </div>
              </>
            )}
          </form>
        </div>
      )}
    </div>
  );
}
