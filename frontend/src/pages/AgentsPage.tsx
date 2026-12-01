import { useEffect, useState } from "react";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import { apiRequest, getHubUrl } from "../api/client";
import type { AgentItem, NetworkAddress, Project, TokenItem } from "../api/types";
import { CopyButton } from "../components/CopyButton";
import { StatusBadge } from "../components/StatusBadge";
import { useI18n } from "../i18n";
import { isTauri, tauriInvoke } from "../lib/platform";

interface Props {
  project: Project | null;
  refreshTick?: number;
}

const CLIENT_TABS = [
  { id: "antigravity", label: "Antigravity" },
  { id: "opencode", label: "OpenCode" },
  { id: "claude_code", label: "Claude Code" },
  { id: "cursor", label: "Cursor" },
  { id: "gemini_cli", label: "Gemini CLI" },
  { id: "codex", label: "Codex CLI" },
] as const;

export function AgentsPage({ project, refreshTick = 0 }: Props) {
  const { t } = useI18n();
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [tokens, setTokens] = useState<TokenItem[]>([]);
  const [addresses, setAddresses] = useState<NetworkAddress[]>([]);
  const [selectedHostUrl, setSelectedHostUrl] = useState(getHubUrl());

  // New agent form
  const [slug, setSlug] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState("worker");
  const [runnerKind, setRunnerKind] = useState("opencode");
  const [caps, setCaps] = useState("");
  const [scopeProject, setScopeProject] = useState(true);
  const [issueToken, setIssueToken] = useState(true);
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [error, setError] = useState("");

  // MCP Config inspector
  const [configAgentId, setConfigAgentId] = useState<string>("");
  const [activeClient, setActiveClient] = useState<string>("antigravity");
  const [tokenInput, setTokenInput] = useState<string>("");
  const [mcpConfigs, setMcpConfigs] = useState<
    Record<string, { file: string; format: string; content: string }>
  >({});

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
    const tok = tokenInput.trim() || freshToken || "<YOUR_AGENTHUB_PAT_TOKEN>";
    void apiRequest<{
      configs: Record<string, { file: string; format: string; content: string }>;
    }>(
      `/api/agents/${configAgentId}/mcp-config?hub_url=${encodeURIComponent(
        selectedHostUrl
      )}&token=${encodeURIComponent(tok)}`
    ).then((res) => setMcpConfigs(res.configs));
  }, [configAgentId, selectedHostUrl, tokenInput, freshToken]);

  const handleCreateAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      const created = await apiRequest<AgentItem>("/api/agents", {
        method: "POST",
        body: JSON.stringify({
          slug: slug.trim(),
          display_name: displayName.trim() || slug.trim(),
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
        setFreshToken(created.issued_token);
        setTokenInput(created.issued_token);
      }
      setConfigAgentId(created.id);
      setSlug("");
      setDisplayName("");
      setCaps("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to register agent");
    }
  };

  const handleDeleteAgent = async (id: string) => {
    await apiRequest(`/api/agents/${id}`, { method: "DELETE" });
    if (configAgentId === id) setConfigAgentId("");
    await load();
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
    setFreshToken(res.token);
    setTokenInput(res.token);
    setTokenName("");
    await load();
  };

  const handleRevokeToken = async (id: string) => {
    await apiRequest(`/api/tokens/${id}`, { method: "DELETE" });
    await load();
  };

  const currentCfg = mcpConfigs[activeClient];

  return (
    <div className="space-y-4">
      {freshToken && (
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

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] text-[#9A9FA8]">{t.agents.slug}</label>
              <input
                type="text"
                required
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="bob-opencode"
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#9A9FA8]">{t.agents.displayName}</label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Bob OpenCode"
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 text-xs text-[#EDEDEF]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] text-[#9A9FA8]">{t.agents.role}</label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2 py-1.5 font-mono text-xs text-[#EDEDEF]"
              >
                <option value="worker">worker</option>
                <option value="orchestrator">orchestrator</option>
                <option value="reviewer">reviewer</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#9A9FA8]">{t.agents.runnerKind}</label>
              <select
                value={runnerKind}
                onChange={(e) => setRunnerKind(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2 py-1.5 font-mono text-xs text-[#EDEDEF]"
              >
                <option value="opencode">opencode</option>
                <option value="claude_code">claude_code</option>
                <option value="codex">codex</option>
                <option value="gemini_cli">gemini_cli</option>
                <option value="cursor">cursor</option>
                <option value="custom">custom</option>
              </select>
            </div>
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
                onClick={() => setConfigAgentId(a.id)}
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
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedHostUrl}
              onChange={(e) => setSelectedHostUrl(e.target.value)}
              className="border border-[#262A33] bg-[#0C0D10] px-2 py-1 font-mono text-xs text-[#EDEDEF]"
            >
              <option value={getHubUrl()}>Current: {getHubUrl()}</option>
              {addresses.map((addr) => (
                <option key={addr.ip} value={addr.hub_url}>
                  {addr.label}: {addr.hub_url}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder={t.agents.pasteToken}
              className="w-64 border border-[#262A33] bg-[#0C0D10] px-2 py-1 font-mono text-xs text-[#EDEDEF] placeholder-[#656B76]"
            />
          </div>
        </div>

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
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[11px] text-[#9A9FA8]">{currentCfg.file}</span>
              <div className="flex items-center gap-2">
                {isTauri() && (
                  <button
                    type="button"
                    onClick={() =>
                      void tauriInvoke("install_mcp_config", {
                        clientKind: activeClient,
                        mcpUrl: `${selectedHostUrl}/mcp`,
                        token: tokenInput.trim() || freshToken || "",
                      })
                    }
                    className="border border-[#262A33] bg-[#191C22] px-2.5 py-1 text-xs text-[#EDEDEF] cursor-pointer"
                  >
                    {t.agents.installLocal}
                  </button>
                )}
                <CopyButton text={currentCfg.content} />
              </div>
            </div>
            <pre className="overflow-x-auto border border-[#262A33] bg-[#0C0D10] p-3 font-mono text-xs text-[#EDEDEF]">
              {currentCfg.content}
            </pre>
          </div>
        ) : (
          <div className="text-xs text-[#656B76]">Register an agent to generate MCP configs.</div>
        )}
      </div>

      <div className="border border-[#262A33] bg-[#121418] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            <KeyRound className="h-3.5 w-3.5" strokeWidth={1.5} />
            {t.agents.tokensTitle}
          </div>
          <form onSubmit={handleMintToken} className="flex gap-2">
            <input
              type="text"
              value={tokenName}
              onChange={(e) => setTokenName(e.target.value)}
              placeholder={t.agents.tokenName}
              className="border border-[#262A33] bg-[#0C0D10] px-2.5 py-1 text-xs text-[#EDEDEF] placeholder-[#656B76]"
            />
            <button
              type="submit"
              className="bg-[#EDEDEF] px-3 py-1 text-xs font-semibold text-[#0C0D10] cursor-pointer"
            >
              {t.agents.mintToken}
            </button>
          </form>
        </div>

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
    </div>
  );
}
