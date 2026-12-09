import { useEffect, useState } from "react";
import { apiRequest, getHubUrl, setHubUrl, setJwt } from "../api/client";
import type { User } from "../api/types";
import { HostServerPanel } from "../components/HostServerPanel";
import { useI18n } from "../i18n";
import {
  APP_VERSION,
  checkGitHubUpdate,
  getHostConfig,
  getLocalServerStatus,
  isTauri,
  openExternalUrl,
  startLocalServer,
  type UpdateCheckResult,
} from "../lib/platform";

interface Props {
  initialInviteCode?: string;
  onAuthenticated: (user: User, joinedProjectSlug?: string) => void;
}

function parseInvitePaste(raw: string): { hubUrl?: string; inviteCode?: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const joinUrlMatch = trimmed.match(/(https?:\/\/[^\s/]+)\/join\/(AH-[A-Za-z0-9-]+)/i);
  if (joinUrlMatch) {
    return {
      hubUrl: joinUrlMatch[1].replace(/\/+$/, ""),
      inviteCode: joinUrlMatch[2].toUpperCase(),
    };
  }

  const serverLine = trimmed.match(/Server\s+URL:\s*(https?:\/\/[^\s]+)/i);
  const codeMatch = trimmed.match(/\b(AH-[A-Za-z0-9]{4,}-[A-Za-z0-9]{4,})\b/i);
  if (serverLine || (trimmed.includes("\n") && codeMatch)) {
    return {
      hubUrl: serverLine ? serverLine[1].replace(/\/+$/, "") : undefined,
      inviteCode: codeMatch ? codeMatch[1].toUpperCase() : undefined,
    };
  }

  if (/^AH-[A-Za-z0-9]{4,}-[A-Za-z0-9]{4,}$/i.test(trimmed)) {
    return { inviteCode: trimmed.toUpperCase() };
  }
  return null;
}

export function AuthPage({ initialInviteCode = "", onAuthenticated }: Props) {
  const { t, lang, setLang } = useI18n();
  const tauriMode = isTauri();
  const [serverUrl, setServerUrl] = useState(getHubUrl());
  const [authTab, setAuthTab] = useState<"connect" | "host">("connect");
  const [mode, setMode] = useState<"setup" | "login" | "invite">(
    initialInviteCode ? "invite" : "login"
  );
  const [inviteCode, setInviteCode] = useState(initialInviteCode);
  const [inviteInfo, setInviteInfo] = useState<{
    project_name: string;
    project_slug: string;
    role: string;
  } | null>(null);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [parsedNotice, setParsedNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);

  const applySmartPaste = (raw: string): boolean => {
    const parsed = parseInvitePaste(raw);
    if (!parsed) return false;
    if (parsed.hubUrl) {
      setServerUrl(parsed.hubUrl);
      setHubUrl(parsed.hubUrl);
    }
    if (parsed.inviteCode) {
      setMode("invite");
      setInviteCode(parsed.inviteCode);
    }
    setError("");
    setParsedNotice(t.auth.inviteParsed);
    window.setTimeout(() => setParsedNotice(""), 3000);
    return true;
  };

  const checkSetup = async (overrideUrl?: string) => {
    try {
      const target = (overrideUrl ?? serverUrl).trim();
      if (target) {
        setHubUrl(target);
      }
      const res = await apiRequest<{ needs_setup: boolean }>("/api/auth/setup-status", {
        auth: false,
      });
      if (res.needs_setup && !initialInviteCode) {
        setMode("setup");
      } else if (!initialInviteCode) {
        setMode((prev) => (prev === "setup" ? "login" : prev));
      }
    } catch {
      // Server unreachable until user starts local server or fixes URL
    }
  };

  useEffect(() => {
    if (!tauriMode) {
      void checkSetup();
      return;
    }

    const bootstrapDesktop = async () => {
      try {
        const [st, cfg] = await Promise.all([getLocalServerStatus(), getHostConfig()]);
        if (st.running) {
          setServerUrl(st.local_url);
          setHubUrl(st.local_url);
          await checkSetup(st.local_url);
        } else if (cfg.auto_start && !initialInviteCode) {
          setAuthTab("host");
          const started = await startLocalServer(cfg.port);
          setServerUrl(started.local_url);
          setHubUrl(started.local_url);
          await checkSetup(started.local_url);
        } else {
          await checkSetup();
        }
      } catch {
        await checkSetup();
      }
    };

    void bootstrapDesktop();
    void checkGitHubUpdate()
      .then(setUpdateInfo)
      .catch(() => {});
  }, [tauriMode]);

  useEffect(() => {
    if (mode !== "invite" || inviteCode.trim().length < 6) {
      setInviteInfo(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiRequest<{
          valid: boolean;
          project_name: string;
          project_slug: string;
          role: string;
        }>(`/api/invites/${encodeURIComponent(inviteCode.trim())}/preview`, { auth: false });
        setInviteInfo(res);
        setError("");
      } catch {
        setInviteInfo(null);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [inviteCode, mode]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    setHubUrl(serverUrl);
    try {
      if (mode === "setup") {
        const res = await apiRequest<{ access_token: string; user: User }>("/api/auth/setup", {
          method: "POST",
          auth: false,
          body: JSON.stringify({
            username,
            display_name: displayName || username,
            password,
          }),
        });
        setJwt(res.access_token);
        onAuthenticated(res.user);
      } else if (mode === "invite") {
        const res = await apiRequest<{
          access_token: string;
          user: User;
          joined_project?: { slug: string };
        }>("/api/auth/register-with-invite", {
          method: "POST",
          auth: false,
          body: JSON.stringify({
            invite_code: inviteCode,
            username,
            display_name: displayName || username,
            password,
          }),
        });
        setJwt(res.access_token);
        onAuthenticated(res.user, res.joined_project?.slug);
      } else {
        const res = await apiRequest<{ access_token: string; user: User }>("/api/auth/login", {
          method: "POST",
          auth: false,
          body: JSON.stringify({ username, password }),
        });
        setJwt(res.access_token);
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setBusy(false);
    }
  };

  const title =
    mode === "setup" ? t.auth.setupTitle : mode === "invite" ? t.auth.joinTitle : t.auth.loginTitle;
  const subtitle =
    mode === "setup"
      ? t.auth.setupSubtitle
      : mode === "invite"
      ? t.auth.joinSubtitle
      : t.auth.loginSubtitle;

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0C0D10] p-4">
      <div className="w-full max-w-lg border border-[#262A33] bg-[#121418] p-6">
        <div className="mb-4 flex items-center justify-between border-b border-[#262A33] pb-3">
          <div className="flex items-center gap-3">
            <img src="/logo.svg" alt="AH" className="h-8 w-8 border border-[#262A33]" />
            <div>
              <div className="font-mono text-xs uppercase tracking-widest text-[#9A9FA8]">
                {t.appName}
              </div>
              <h1 className="mt-0.5 text-base font-semibold text-[#EDEDEF]">{title}</h1>
            </div>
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

        {tauriMode && (
          <div className="mb-4 grid grid-cols-2 border border-[#262A33]">
            <button
              type="button"
              onClick={() => setAuthTab("connect")}
              className={`py-1.5 text-xs cursor-pointer ${
                authTab === "connect"
                  ? "bg-[#EDEDEF] font-semibold text-[#0C0D10]"
                  : "bg-[#0C0D10] text-[#9A9FA8] hover:text-[#EDEDEF]"
              }`}
            >
              {t.auth.connectTab}
            </button>
            <button
              type="button"
              onClick={() => setAuthTab("host")}
              className={`border-l border-[#262A33] py-1.5 text-xs cursor-pointer ${
                authTab === "host"
                  ? "bg-[#EDEDEF] font-semibold text-[#0C0D10]"
                  : "bg-[#0C0D10] text-[#9A9FA8] hover:text-[#EDEDEF]"
              }`}
            >
              {t.auth.hostTab}
            </button>
          </div>
        )}

        {tauriMode && authTab === "host" && (
          <div className="mb-4">
            <HostServerPanel
              compact
              onServerStarted={(localUrl) => {
                setServerUrl(localUrl);
                setHubUrl(localUrl);
                void checkSetup(localUrl);
              }}
            />
          </div>
        )}

        <p className="mb-4 text-xs text-[#9A9FA8]">{subtitle}</p>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="mb-1 block text-xs text-[#9A9FA8]">{t.common.serverUrl}</label>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={serverUrl}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData("text");
                  if (applySmartPaste(pasted)) {
                    e.preventDefault();
                  }
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!applySmartPaste(val)) {
                    setServerUrl(val);
                  }
                }}
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF] focus:border-[#3A404D] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void checkSetup()}
                className="border border-[#262A33] bg-[#191C22] px-2.5 py-1.5 text-xs text-[#EDEDEF] hover:border-[#3A404D] cursor-pointer"
              >
                {t.auth.checkBtn}
              </button>
            </div>
            {mode !== "setup" && (
              <div className="mt-1 text-[11px] text-[#656B76]">{t.auth.pasteInviteHint}</div>
            )}
            {parsedNotice && (
              <div className="mt-1.5 border border-[#3D9970] bg-[#0C0D10] px-2.5 py-1 text-[11px] text-[#3D9970]">
                {parsedNotice}
              </div>
            )}
          </div>

          {mode === "invite" && (
            <div>
              <label className="mb-1 block text-xs text-[#9A9FA8]">{t.auth.inviteCode}</label>
              <input
                type="text"
                required
                value={inviteCode}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData("text");
                  if (applySmartPaste(pasted)) {
                    e.preventDefault();
                  }
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!applySmartPaste(val)) {
                    setInviteCode(val);
                  }
                }}
                placeholder="AH-XXXX-XXXX"
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs uppercase text-[#EDEDEF] focus:border-[#3A404D] focus:outline-none"
              />
              {inviteInfo && (
                <div className="mt-1.5 border border-[#3D9970] bg-[#0C0D10] px-2.5 py-1 text-xs text-[#EDEDEF]">
                  {t.auth.invitedTo}: <span className="font-mono">{inviteInfo.project_name}</span> (
                  {inviteInfo.role})
                </div>
              )}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs text-[#9A9FA8]">{t.auth.username}</label>
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF] focus:border-[#3A404D] focus:outline-none"
            />
          </div>

          {(mode === "setup" || mode === "invite") && (
            <div>
              <label className="mb-1 block text-xs text-[#9A9FA8]">{t.auth.displayName}</label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF] focus:border-[#3A404D] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs text-[#9A9FA8]">{t.auth.password}</label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF] focus:border-[#3A404D] focus:outline-none"
            />
          </div>

          {error && (
            <div className="border border-[#B84A4A] bg-[#191C22] px-3 py-2 text-xs text-[#B84A4A]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full bg-[#EDEDEF] py-2 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] disabled:opacity-50 cursor-pointer"
          >
            {mode === "setup"
              ? t.auth.setupSubmit
              : mode === "invite"
              ? t.auth.joinSubmit
              : t.auth.loginSubmit}
          </button>
        </form>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#262A33] pt-3">
          {mode !== "setup" ? (
            <button
              type="button"
              onClick={() => {
                setError("");
                setMode(mode === "invite" ? "login" : "invite");
              }}
              className="text-xs text-[#9A9FA8] hover:text-[#EDEDEF] cursor-pointer"
            >
              {mode === "invite" ? t.auth.haveAccount : t.auth.useInvite}
            </button>
          ) : (
            <span className="font-mono text-[11px] text-[#656B76]">v{APP_VERSION}</span>
          )}

          {updateInfo?.has_update ? (
            <button
              type="button"
              onClick={() => void openExternalUrl(updateInfo.release_url)}
              className="border border-[#3A404D] bg-[#191C22] px-2 py-0.5 font-mono text-[11px] text-[#EDEDEF] hover:border-[#EDEDEF] cursor-pointer"
            >
              {t.updater.sidebarBadge}: v{updateInfo.latest_version}
            </button>
          ) : mode !== "setup" ? (
            <span className="font-mono text-[11px] text-[#656B76]">v{APP_VERSION}</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
