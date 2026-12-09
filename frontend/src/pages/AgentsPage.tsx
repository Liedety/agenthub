import { useEffect, useState } from "react";
import { Activity, ChevronDown, KeyRound, Plus, RefreshCw, Trash2 } from "lucide-react";
import { apiRequest, getHubUrl } from "../api/client";
import type { AgentItem, NetworkAddress, Project, TokenItem } from "../api/types";
import { buildWatchPrompt } from "../components/AutopilotBar";
import { CopyButton } from "../components/CopyButton";
import { DarkSelect } from "../components/DarkSelect";
import { StatusBadge } from "../components/StatusBadge";
import { useI18n } from "../i18n";
import { APP_VERSION, formatRelativeTime, isTauri, tauriInvoke } from "../lib/platform";

interface Props {
  project: Project | null;
  refreshTick?: number;
  onAgentsUpdated?: () => void;
}

const CLIENT_TABS = [
  { id: "antigravity", label: "Antigravity" },
  { id: "opencode", label: "OpenCode" },
  { id: "claude_code", label: "Claude Code" },
  { id: "cursor", label: "Cursor" },
  { id: "gemini_cli", label: "Gemini CLI" },
  { id: "codex", label: "Codex CLI" },
] as const;

const CYRILLIC_MAP: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh", з: "z", и: "i",
  й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t",
  у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y",
  ь: "", э: "e", ю: "yu", я: "ya",
};

function autoSlugFromName(name: string, fallbackKind: string): string {
  const lower = name.trim().toLowerCase();
  let translit = "";
  for (const ch of lower) {
    translit += CYRILLIC_MAP[ch] ?? ch;
  }
  const clean = translit.replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  if (clean.length >= 2 && /^[a-z0-9]/.test(clean)) {
    return clean;
  }
  return `${fallbackKind.replace(/_/g, "-")}-${Math.random().toString(36).slice(2, 6)}`;
}

async function parseMcpHttpResponse(resp: Response): Promise<Record<string, unknown>> {
  const text = await resp.text();
  const ct = resp.headers.get("content-type") || "";
  if (
    ct.includes("text/event-stream") ||
    text.trimStart().startsWith("event:") ||
    text.trimStart().startsWith("data:")
  ) {
    const dataLines = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    for (let i = dataLines.length - 1; i >= 0; i -= 1) {
      try {
        return JSON.parse(dataLines[i]) as Record<string, unknown>;
      } catch {
        // Check preceding frame
      }
    }
    throw new Error(`Invalid SSE response: ${text.slice(0, 120)}`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

export function AgentsPage({ project, refreshTick = 0, onAgentsUpdated }: Props) {
  const { lang, t } = useI18n();
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [tokens, setTokens] = useState<TokenItem[]>([]);
  const [addresses, setAddresses] = useState<NetworkAddress[]>([]);
  const [selectedHostUrl, setSelectedHostUrl] = useState(getHubUrl());

  // New agent form
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState("worker");
  const [runnerKind, setRunnerKind] = useState("antigravity");
  const [caps, setCaps] = useState("");
  const [scopeProject, setScopeProject] = useState(true);
  const [issueToken, setIssueToken] = useState(true);
  const [showAdvancedForm, setShowAdvancedForm] = useState(false);
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [tokensByAgent, setTokensByAgent] = useState<Record<string, string>>({});
  const [error, setError] = useState("");

  // MCP Config inspector
  const [configAgentId, setConfigAgentId] = useState<string>("");
  const [activeClient, setActiveClient] = useState<string>("antigravity");
  const [tokenInput, setTokenInput] = useState<string>("");
  const [mcpConfigs, setMcpConfigs] = useState<
    Record<string, { file: string; format: string; content: string }>
  >({});
  const [showManualConfig, setShowManualConfig] = useState(false);
  const [showTokens, setShowTokens] = useState(false);
  const [installFeedback, setInstallFeedback] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [rotating, setRotating] = useState(false);
  const [testingMcp, setTestingMcp] = useState(false);
  const [mcpTestResult, setMcpTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  // Standalone PAT mint
  const [tokenName, setTokenName] = useState("");

  const load = async () => {
    const [myAgents, tokList, netInfo] = await Promise.all([
      apiRequest<AgentItem[]>("/api/agents"),
      apiRequest<TokenItem[]>("/api/tokens"),
      apiRequest<{ addresses: NetworkAddress[] }>("/api/system/network-info"),
    ]);
    setAgents(myAgents);
    setTokens(tokList);
    setAddresses(netInfo.addresses);
    if (!configAgentId && myAgents.length > 0) {
      setConfigAgentId(myAgents[0].id);
    }
  };

  useEffect(() => {
    void load();
  }, [refreshTick]);

  useEffect(() => {
    if (!configAgentId) return;
    const tok =
      tokenInput.trim() || tokensByAgent[configAgentId] || "<YOUR_AGENTHUB_PAT_TOKEN>";
    void apiRequest<{
      configs: Record<string, { file: string; format: string; content: string }>;
    }>(
      `/api/agents/${configAgentId}/mcp-config?hub_url=${encodeURIComponent(
        selectedHostUrl
      )}&token=${encodeURIComponent(tok)}`
    ).then((res) => setMcpConfigs(res.configs));
  }, [configAgentId, selectedHostUrl, tokenInput, tokensByAgent]);

  const handleSelectAgent = (id: string) => {
    setConfigAgentId(id);
    setInstallFeedback(null);
    setMcpTestResult(null);
    setTokenInput(tokensByAgent[id] || "");
  };

  const handleCreateAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const effectiveSlug = slugTouched && slug.trim()
      ? slug.trim()
      : autoSlugFromName(displayName, runnerKind);
    try {
      const created = await apiRequest<AgentItem>("/api/agents", {
        method: "POST",
        body: JSON.stringify({
          slug: effectiveSlug,
          display_name: displayName.trim() || effectiveSlug,
          role,
          runner_kind: runnerKind,
          capabilities: caps
            .split(",")
            .map((x) => x.trim())
            .filter(Boolean),
          project_slug: scopeProject && project ? project.slug : null,
          issue_token: issueToken,
        }),
      });
      if (created.issued_token) {
        const tok = created.issued_token;
        setTokensByAgent((prev) => ({ ...prev, [created.id]: tok }));
        setFreshToken(tok);
        setTokenInput(tok);
      }
      setConfigAgentId(created.id);
      setActiveClient(runnerKind === "custom" ? "antigravity" : runnerKind);
      setInstallFeedback(null);
      setMcpTestResult(null);
      setSlug("");
      setSlugTouched(false);
      setDisplayName("");
      setCaps("");
      await load();
      onAgentsUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to register agent");
    }
  };

  const handleDeleteAgent = async (id: string) => {
    await apiRequest(`/api/agents/${id}`, { method: "DELETE" });
    setTokensByAgent((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (configAgentId === id) {
      setConfigAgentId("");
      setTokenInput("");
    }
    await load();
    onAgentsUpdated?.();
  };

  const handleMintToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenName.trim()) return;
    const res = await apiRequest<{ token: string }>("/api/tokens", {
      method: "POST",
      body: JSON.stringify({
        name: tokenName.trim(),
        agent_id: configAgentId || null,
        project_slug: project?.slug || null,
      }),
    });
    if (configAgentId) {
      setTokensByAgent((prev) => ({ ...prev, [configAgentId]: res.token }));
    }
    setFreshToken(res.token);
    setTokenInput(res.token);
    setTokenName("");
    await load();
  };

  const handleRevokeToken = async (id: string) => {
    await apiRequest(`/api/tokens/${id}`, { method: "DELETE" });
    await load();
  };

  const resolveActiveToken = (overrideToken?: string): string => {
    const fallback = configAgentId ? tokensByAgent[configAgentId] || "" : freshToken || "";
    const raw = overrideToken ?? (tokenInput.trim() || fallback);
    const clean = raw.trim();
    if (!clean || clean.includes("<YOUR_AGENTHUB_PAT_TOKEN>")) return "";
    return clean;
  };

  const handleInstallLocal = async (overrideToken?: string) => {
    setInstallFeedback(null);
    const tok = resolveActiveToken(overrideToken);
    if (!tok) {
      setInstallFeedback({ ok: false, text: t.agents.tokenRequired });
      return;
    }
    const cleanHost = selectedHostUrl.trim().replace(/\/+$/, "");
    try {
      const writtenPath = await tauriInvoke<string>("install_mcp_config", {
        clientKind: activeClient,
        mcpUrl: `${cleanHost}/mcp`,
        token: tok,
      });
      setInstallFeedback({
        ok: true,
        text: `${t.agents.installedOk}: ${writtenPath}. ${t.agents.reloadChatHint}`,
      });
    } catch (err) {
      setInstallFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Failed to write local MCP config",
      });
    }
  };

  const handleRotateAndInstall = async () => {
    if (!configAgentId) return;
    setRotating(true);
    setInstallFeedback(null);
    setMcpTestResult(null);
    try {
      const res = await apiRequest<{ token: string }>(`/api/agents/${configAgentId}/rotate-token`, {
        method: "POST",
        body: JSON.stringify({ revoke_previous: true }),
      });
      setTokensByAgent((prev) => ({ ...prev, [configAgentId]: res.token }));
      setFreshToken(res.token);
      setTokenInput(res.token);
      await load();
      if (isTauri()) {
        await handleInstallLocal(res.token);
      }
    } catch (err) {
      setInstallFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "Failed to rotate token",
      });
    } finally {
      setRotating(false);
    }
  };

  const handleTestMcp = async () => {
    setMcpTestResult(null);
    const tok = resolveActiveToken();
    if (!tok) {
      setMcpTestResult({ ok: false, text: t.agents.tokenRequired });
      return;
    }
    setTestingMcp(true);
    const t0 = performance.now();
    const mcpEndpoint = `${selectedHostUrl.trim().replace(/\/+$/, "")}/mcp`;
    try {
      const baseHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${tok}`,
      };
      const initResp = await fetch(mcpEndpoint, {
        method: "POST",
        headers: baseHeaders,
        signal: AbortSignal.timeout(6000),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "AgentHub-UI-Probe", version: APP_VERSION },
          },
        }),
      });
      if (!initResp.ok) {
        const bodyText = await initResp.text();
        throw new Error(`HTTP ${initResp.status}: ${bodyText.slice(0, 140)}`);
      }
      const sessionId = initResp.headers.get("mcp-session-id");
      const listResp = await fetch(mcpEndpoint, {
        method: "POST",
        headers: {
          ...baseHeaders,
          ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        },
        signal: AbortSignal.timeout(6000),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        }),
      });
      if (!listResp.ok) {
        const bodyText = await listResp.text();
        throw new Error(`HTTP ${listResp.status}: ${bodyText.slice(0, 140)}`);
      }
      const parsed = await parseMcpHttpResponse(listResp);
      const resultObj = parsed.result as { tools?: unknown[] } | undefined;
      const toolCount = Array.isArray(resultObj?.tools) ? resultObj.tools.length : 0;
      const elapsed = Math.round(performance.now() - t0);
      setMcpTestResult({
        ok: true,
        text: `${t.agents.mcpTestOk} · ${toolCount} tools · ${elapsed}ms`,
      });
    } catch (err) {
      setMcpTestResult({
        ok: false,
        text: `${t.agents.mcpTestFail}: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setTestingMcp(false);
    }
  };

  const currentCfg = mcpConfigs[activeClient];
  const selectedAgentObj = agents.find((a) => a.id === configAgentId) || null;
  const isLocalhostUrl = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(selectedHostUrl);
  const hasRemoteIp = addresses.some((a) => a.kind === "tailscale" || a.kind === "lan");
  const starterPrompt = project
    ? `Connect to AgentHub project "${project.slug}" via MCP.\nCall get_agent_brief(project_slug="${project.slug}") first to load the vision, active tasks, and unread messages, then report readiness or start working.`
    : `Call list_projects() via AgentHub MCP to see available projects, then call get_agent_brief(project_slug="<slug>") to load full context.`;
  const watchPrompt = project
    ? buildWatchPrompt(project.slug, selectedAgentObj?.slug)
    : starterPrompt;

  return (
    <div className="space-y-4">
      {freshToken && showManualConfig && (
        <div className="border border-[#3D9970] bg-[#121418] p-3">
          <div className="mb-1.5 text-xs font-semibold text-[#3D9970]">
            {t.agents.newTokenNotice}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0C0D10] p-2 border border-[#262A33]">
            <code className="break-all font-mono text-xs text-[#EDEDEF]">{freshToken}</code>
            <CopyButton text={freshToken} />
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <form onSubmit={handleCreateAgent} className="border border-[#262A33] bg-[#121418] p-4 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            {t.agents.registerAgent}
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-[#9A9FA8]">{t.agents.displayName}</label>
            <input
              type="text"
              required={!showAdvancedForm || !slug.trim()}
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                if (!slugTouched) {
                  setSlug(autoSlugFromName(e.target.value, runnerKind));
                }
              }}
              placeholder={t.agents.agentNamePlaceholder}
              className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF] placeholder-[#656B76]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] text-[#9A9FA8]">{t.agents.runnerKind}</label>
              <DarkSelect
                value={runnerKind}
                onChange={setRunnerKind}
                options={[
                  { value: "antigravity", label: "antigravity" },
                  { value: "opencode", label: "opencode" },
                  { value: "claude_code", label: "claude_code" },
                  { value: "codex", label: "codex" },
                  { value: "gemini_cli", label: "gemini_cli" },
                  { value: "cursor", label: "cursor" },
                  { value: "custom", label: "custom" },
                ]}
                className="w-full font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#9A9FA8]">{t.agents.role}</label>
              <DarkSelect
                value={role}
                onChange={setRole}
                options={[
                  { value: "worker", label: "worker" },
                  { value: "orchestrator", label: "orchestrator" },
                  { value: "reviewer", label: "reviewer" },
                ]}
                className="w-full font-mono"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowAdvancedForm((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[11px] text-[#9A9FA8] hover:text-[#EDEDEF] cursor-pointer"
          >
            <ChevronDown
              className={`h-3 w-3 transition-transform ${showAdvancedForm ? "rotate-180" : ""}`}
              strokeWidth={1.5}
            />
            {showAdvancedForm ? t.tasks.hideAdvanced : t.tasks.advancedToggle}
          </button>

          {showAdvancedForm && (
            <div className="space-y-2.5 border-t border-[#262A33] pt-2.5">
              <div>
                <label className="mb-1 block text-[11px] text-[#9A9FA8]">{t.agents.slug}</label>
                <input
                  type="text"
                  value={slug}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setSlug(e.target.value);
                  }}
                  placeholder="auto-generated"
                  className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF]"
                />
              </div>

              <input
                type="text"
                value={caps}
                onChange={(e) => setCaps(e.target.value)}
                placeholder={t.agents.capabilities}
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF] placeholder-[#656B76]"
              />

              <div className="flex flex-wrap gap-4 text-xs text-[#9A9FA8]">
                {project && (
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={scopeProject}
                      onChange={(e) => setScopeProject(e.target.checked)}
                    />
                    <span>
                      {t.agents.projectScope}: <code className="font-mono">{project.slug}</code>
                    </span>
                  </label>
                )}
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={issueToken}
                    onChange={(e) => setIssueToken(e.target.checked)}
                  />
                  <span>{t.agents.issueTokenNow}</span>
                </label>
              </div>
            </div>
          )}

          {error && (
            <div className="border border-[#B84A4A] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#B84A4A]">
              {error}
            </div>
          )}

          <button
            type="submit"
            className="inline-flex items-center gap-1.5 bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
            {t.agents.registerAgent}
          </button>
        </form>

        <div className="border border-[#262A33] bg-[#121418] p-4 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            {t.nav.agents} ({agents.length})
          </div>
          <div className="max-h-64 space-y-2 overflow-y-auto">
            {agents.map((a) => (
              <div
                key={a.id}
                onClick={() => handleSelectAgent(a.id)}
                className={`flex items-center justify-between border p-2.5 cursor-pointer ${
                  configAgentId === a.id
                    ? "border-[#EDEDEF] bg-[#191C22]"
                    : "border-[#262A33] bg-[#0C0D10]"
                }`}
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-medium text-[#EDEDEF]">{a.slug}</span>
                    <StatusBadge status={a.status} />
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-[#656B76]">
                    {a.role} · {a.runner_kind}
                    {a.project_slug ? ` · ${a.project_slug}` : ""}
                    {` · ${formatRelativeTime(a.last_seen_at, lang)}`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleDeleteAgent(a.id);
                  }}
                  className="p-1 text-[#656B76] hover:text-[#B84A4A] cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="border border-[#262A33] bg-[#121418] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            {t.agents.mcpConfigTitle}
          </span>
          <div className="w-64">
            <DarkSelect
              value={selectedHostUrl}
              onChange={setSelectedHostUrl}
              options={[
                { value: getHubUrl(), label: `Current: ${getHubUrl()}` },
                ...addresses.map((addr) => ({
                  value: addr.hub_url,
                  label: `${addr.label}: ${addr.hub_url}`,
                })),
              ]}
              className="w-full font-mono"
            />
          </div>
        </div>

        {isLocalhostUrl && hasRemoteIp && (
          <div className="border border-[#B8862D] bg-[#0C0D10] px-2.5 py-1.5 text-[11px] text-[#B8862D]">
            {t.agents.localhostWarning}
          </div>
        )}

        <div className="flex flex-wrap border-b border-[#262A33]">
          {CLIENT_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveClient(tab.id)}
              className={`border-b-2 px-3 py-1.5 text-xs cursor-pointer ${
                activeClient === tab.id
                  ? "border-[#EDEDEF] font-semibold text-[#EDEDEF]"
                  : "border-transparent text-[#9A9FA8] hover:text-[#EDEDEF]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {currentCfg ? (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-[#9A9FA8]">{currentCfg.file}</span>
              <div className="flex flex-wrap items-center gap-2">
                {isTauri() ? (
                  <button
                    type="button"
                    disabled={rotating}
                    onClick={() => void handleRotateAndInstall()}
                    className="inline-flex items-center gap-1.5 bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                    {t.agents.quickConnectBtn}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={rotating}
                    onClick={() => void handleRotateAndInstall()}
                    className="inline-flex items-center gap-1.5 bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                    {t.agents.rotateToken}
                  </button>
                )}

                <button
                  type="button"
                  disabled={testingMcp}
                  onClick={() => void handleTestMcp()}
                  className="inline-flex items-center gap-1.5 border border-[#262A33] bg-[#191C22] px-2.5 py-1.5 text-xs text-[#EDEDEF] hover:border-[#3A404D] disabled:opacity-50 cursor-pointer"
                >
                  <Activity className="h-3.5 w-3.5" strokeWidth={1.5} />
                  {testingMcp ? t.agents.testingMcp : t.agents.testMcp}
                </button>

                <CopyButton text={watchPrompt} label={t.agents.copyWatchPrompt} />

                <button
                  type="button"
                  onClick={() => setShowManualConfig((prev) => !prev)}
                  className="border border-[#262A33] bg-[#191C22] px-2.5 py-1.5 text-xs text-[#9A9FA8] hover:text-[#EDEDEF] cursor-pointer"
                >
                  {showManualConfig ? t.agents.hideManualConfig : t.agents.showManualConfig}
                </button>
              </div>
            </div>

            {installFeedback && (
              <div
                className={`border px-2.5 py-1.5 font-mono text-[11px] ${
                  installFeedback.ok
                    ? "border-[#3D9970] bg-[#0C0D10] text-[#3D9970]"
                    : "border-[#B84A4A] bg-[#0C0D10] text-[#B84A4A]"
                }`}
              >
                {installFeedback.text}
              </div>
            )}
            {mcpTestResult && (
              <div
                className={`border px-2.5 py-1.5 font-mono text-[11px] ${
                  mcpTestResult.ok
                    ? "border-[#3D9970] bg-[#0C0D10] text-[#3D9970]"
                    : "border-[#B84A4A] bg-[#0C0D10] text-[#B84A4A]"
                }`}
              >
                {mcpTestResult.text}
              </div>
            )}

            {showManualConfig && (
              <div className="space-y-2 border-t border-[#262A33] pt-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input
                    type="text"
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder={t.agents.pasteToken}
                    className="min-w-[220px] flex-1 border border-[#262A33] bg-[#0C0D10] px-2.5 py-1 font-mono text-xs text-[#EDEDEF] placeholder-[#656B76]"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    {isTauri() && (
                      <button
                        type="button"
                        onClick={() => void handleInstallLocal()}
                        className="border border-[#262A33] bg-[#191C22] px-2.5 py-1 text-xs text-[#EDEDEF] hover:border-[#3A404D] cursor-pointer"
                      >
                        {t.agents.installLocal}
                      </button>
                    )}
                    <CopyButton text={starterPrompt} label={t.agents.copyStarterPrompt} />
                    <CopyButton text={currentCfg.content} />
                  </div>
                </div>
                <pre className="overflow-x-auto border border-[#262A33] bg-[#0C0D10] p-3 font-mono text-xs text-[#EDEDEF]">
                  {currentCfg.content}
                </pre>
              </div>
            )}
          </div>
        ) : (
          <div className="text-xs text-[#656B76]">Register an agent to generate MCP configs.</div>
        )}
      </div>

      <div className="border border-[#262A33] bg-[#121418] p-4 space-y-3">
        <button
          type="button"
          onClick={() => setShowTokens((prev) => !prev)}
          className="flex w-full items-center justify-between text-left cursor-pointer"
        >
          <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            <KeyRound className="h-3.5 w-3.5" strokeWidth={1.5} />
            {t.agents.tokensTitle} ({tokens.length})
          </span>
          <span className="text-[11px] text-[#9A9FA8]">
            {showTokens ? t.agents.hideTokens : t.agents.showTokens}
          </span>
        </button>

        {showTokens && (
          <div className="space-y-3 border-t border-[#262A33] pt-3">
            <form onSubmit={handleMintToken} className="flex flex-wrap gap-2">
              <input
                type="text"
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                placeholder={t.agents.tokenName}
                className="flex-1 min-w-[180px] border border-[#262A33] bg-[#0C0D10] px-2.5 py-1 text-xs text-[#EDEDEF] placeholder-[#656B76]"
              />
              <button
                type="submit"
                className="bg-[#EDEDEF] px-3 py-1 text-xs font-semibold text-[#0C0D10] cursor-pointer"
              >
                {t.agents.mintToken}
              </button>
            </form>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[#262A33] font-mono text-[11px] uppercase text-[#656B76]">
                    <th className="py-1.5 pr-3">Name</th>
                    <th className="py-1.5 pr-3">Prefix</th>
                    <th className="py-1.5 pr-3">Agent</th>
                    <th className="py-1.5 pr-3">Scopes</th>
                    <th className="py-1.5 text-right">{t.common.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#262A33]">
                  {tokens.map((tok) => (
                    <tr key={tok.id}>
                      <td className="py-2 pr-3 text-[#EDEDEF]">{tok.name}</td>
                      <td className="py-2 pr-3 font-mono text-[#9A9FA8]">{tok.token_prefix}...</td>
                      <td className="py-2 pr-3 font-mono text-[#9A9FA8]">{tok.agent_slug || "—"}</td>
                      <td className="py-2 pr-3 font-mono text-[11px] text-[#656B76]">
                        {tok.scopes.join(", ")}
                      </td>
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          onClick={() => void handleRevokeToken(tok.id)}
                          className="text-xs text-[#B84A4A] hover:underline cursor-pointer"
                        >
                          {t.common.revoke}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
