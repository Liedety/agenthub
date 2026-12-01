import { useEffect, useState } from "react";
import { UserPlus } from "lucide-react";
import { apiRequest, getHubUrl } from "../api/client";
import type { InviteItem, NetworkAddress, Project, ProjectMemberItem } from "../api/types";
import { CopyButton } from "../components/CopyButton";
import { useI18n } from "../i18n";

interface Props {
  project: Project;
  onProjectJoined: () => void;
}

export function AccessPage({ project, onProjectJoined }: Props) {
  const { t } = useI18n();
  const [members, setMembers] = useState<ProjectMemberItem[]>([]);
  const [invites, setInvites] = useState<InviteItem[]>([]);
  const [addresses, setAddresses] = useState<NetworkAddress[]>([]);
  const [hostUrl, setHostUrl] = useState(getHubUrl());

  // Create invite form
  const [inviteRole, setInviteRole] = useState("member");
  const [maxUses, setMaxUses] = useState("1");
  const [expiresHours, setExpiresHours] = useState("72");
  const [createdCode, setCreatedCode] = useState<string | null>(null);

  // Redeem invite
  const [redeemCode, setRedeemCode] = useState("");
  const [redeemMsg, setRedeemMsg] = useState("");
  const [error, setError] = useState("");

  const isAdmin = project.my_role === "admin";

  const load = async () => {
    const [mRes, netRes] = await Promise.all([
      apiRequest<ProjectMemberItem[]>(`/api/projects/${project.slug}/members`),
      apiRequest<{ addresses: NetworkAddress[] }>("/api/system/network-info"),
    ]);
    setMembers(mRes);
    setAddresses(netRes.addresses);
    if (netRes.addresses.length > 0 && hostUrl.includes("127.0.0.1")) {
      setHostUrl(netRes.addresses[0].hub_url);
    }
    if (isAdmin) {
      const invRes = await apiRequest<InviteItem[]>(`/api/projects/${project.slug}/invites`);
      setInvites(invRes);
    }
  };

  useEffect(() => {
    setCreatedCode(null);
    setError("");
    void load();
  }, [project.slug]);

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      const res = await apiRequest<{ code: string }>(`/api/projects/${project.slug}/invites`, {
        method: "POST",
        body: JSON.stringify({
          role: inviteRole,
          max_uses: maxUses ? Number(maxUses) : null,
          expires_in_hours: expiresHours ? Number(expiresHours) : null,
        }),
      });
      setCreatedCode(res.code);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create invite");
    }
  };

  const handleRevokeInvite = async (id: string) => {
    await apiRequest(`/api/projects/${project.slug}/invites/${id}`, { method: "DELETE" });
    await load();
  };

  const handleRoleChange = async (userId: string, role: string) => {
    try {
      await apiRequest(`/api/projects/${project.slug}/members/${userId}`, {
        method: "PATCH",
        body: JSON.stringify({ role }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update role");
    }
  };

  const handleRemoveMember = async (userId: string) => {
    try {
      await apiRequest(`/api/projects/${project.slug}/members/${userId}`, {
        method: "DELETE",
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove member");
    }
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    setRedeemMsg("");
    setError("");
    try {
      const res = await apiRequest<{ project_slug: string }>("/api/invites/redeem", {
        method: "POST",
        body: JSON.stringify({ code: redeemCode }),
      });
      setRedeemMsg(`Joined ${res.project_slug}`);
      setRedeemCode("");
      onProjectJoined();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to redeem invite");
    }
  };

  const cleanHost = hostUrl.replace(/\/+$/, "");
  const inviteLink = createdCode ? `${cleanHost}/join/${createdCode}` : "";
  const onboardingBundle = createdCode
    ? `AgentHub Project: ${project.name} (${project.slug})\nServer URL: ${cleanHost}\nInvite Link: ${inviteLink}\nInvite Code: ${createdCode}`
    : "";

  return (
    <div className="space-y-4">
      {error && (
        <div className="border border-[#B84A4A] bg-[#121418] px-3 py-2 text-xs text-[#B84A4A]">
          {error}
        </div>
      )}

      {isAdmin && (
        <div className="border border-[#262A33] bg-[#121418] p-4 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            <UserPlus className="h-3.5 w-3.5" strokeWidth={1.5} />
            {t.access.createInvite}
          </div>

          <form onSubmit={handleCreateInvite} className="grid grid-cols-1 gap-2 sm:grid-cols-5">
            <div>
              <label className="mb-1 block text-[11px] text-[#9A9FA8]">
                {t.access.hostAddress}
              </label>
              <select
                value={hostUrl}
                onChange={(e) => setHostUrl(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2 py-1.5 font-mono text-xs text-[#EDEDEF]"
              >
                <option value={getHubUrl()}>Current: {getHubUrl()}</option>
                {addresses.map((addr) => (
                  <option key={addr.ip} value={addr.hub_url}>
                    {addr.label}: {addr.ip}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#9A9FA8]">
                {t.access.inviteRole}
              </label>
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2 py-1.5 font-mono text-xs text-[#EDEDEF]"
              >
                <option value="member">member</option>
                <option value="viewer">viewer</option>
                <option value="admin">admin</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#9A9FA8]">{t.access.maxUses}</label>
              <input
                type="number"
                min={1}
                value={maxUses}
                onChange={(e) => setMaxUses(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF]"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[#9A9FA8]">
                {t.access.expiresHours}
              </label>
              <input
                type="number"
                min={1}
                value={expiresHours}
                onChange={(e) => setExpiresHours(e.target.value)}
                className="w-full border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs text-[#EDEDEF]"
              />
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                className="w-full bg-[#EDEDEF] py-1.5 text-xs font-semibold text-[#0C0D10] hover:bg-[#D8DADF] cursor-pointer"
              >
                {t.access.createInvite}
              </button>
            </div>
          </form>

          {createdCode && (
            <div className="border border-[#3D9970] bg-[#0C0D10] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-mono text-xs text-[#EDEDEF]">
                  {t.access.inviteCreated}: <span className="font-semibold">{createdCode}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <CopyButton text={inviteLink} label={t.access.copyLink} />
                  <CopyButton text={onboardingBundle} label={t.access.copyBundle} />
                </div>
              </div>
              <pre className="overflow-x-auto border border-[#262A33] bg-[#121418] p-2.5 font-mono text-[11px] text-[#9A9FA8]">
                {onboardingBundle}
              </pre>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="border border-[#262A33] bg-[#121418] p-4 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
            {t.access.membersTitle} ({members.length})
          </div>
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#262A33] font-mono text-[11px] uppercase text-[#656B76]">
                <th className="py-1.5 pr-2">User</th>
                <th className="py-1.5 pr-2">{t.common.role}</th>
                <th className="py-1.5 text-right">{t.common.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#262A33]">
              {members.map((m) => (
                <tr key={m.user_id}>
                  <td className="py-2 pr-2">
                    <div className="text-[#EDEDEF]">{m.display_name}</div>
                    <div className="font-mono text-[11px] text-[#656B76]">@{m.username}</div>
                  </td>
                  <td className="py-2 pr-2">
                    {isAdmin ? (
                      <select
                        value={m.role}
                        onChange={(e) => void handleRoleChange(m.user_id, e.target.value)}
                        className="border border-[#262A33] bg-[#0C0D10] px-2 py-1 font-mono text-xs text-[#EDEDEF]"
                      >
                        <option value="admin">admin</option>
                        <option value="member">member</option>
                        <option value="viewer">viewer</option>
                      </select>
                    ) : (
                      <span className="font-mono text-[#9A9FA8]">{m.role}</span>
                    )}
                  </td>
                  <td className="py-2 text-right">
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => void handleRemoveMember(m.user_id)}
                        className="text-xs text-[#B84A4A] hover:underline cursor-pointer"
                      >
                        {t.common.revoke}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="space-y-4">
          {isAdmin && (
            <div className="border border-[#262A33] bg-[#121418] p-4 space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
                {t.access.invitesTitle}
              </div>
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[#262A33] font-mono text-[11px] uppercase text-[#656B76]">
                    <th className="py-1.5 pr-2">Prefix</th>
                    <th className="py-1.5 pr-2">{t.common.role}</th>
                    <th className="py-1.5 pr-2">{t.access.uses}</th>
                    <th className="py-1.5 text-right">{t.common.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#262A33]">
                  {invites.map((inv) => (
                    <tr key={inv.id}>
                      <td className="py-2 pr-2 font-mono text-[#EDEDEF]">{inv.code_prefix}...</td>
                      <td className="py-2 pr-2 font-mono text-[#9A9FA8]">{inv.role}</td>
                      <td className="py-2 pr-2 font-mono text-[#9A9FA8]">
                        {inv.uses_count}/{inv.max_uses ?? "-"}
                      </td>
                      <td className="py-2 text-right">
                        {inv.revoked ? (
                          <span className="font-mono text-[11px] text-[#656B76]">revoked</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleRevokeInvite(inv.id)}
                            className="text-xs text-[#B84A4A] hover:underline cursor-pointer"
                          >
                            {t.common.revoke}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <form
            onSubmit={handleRedeem}
            className="border border-[#262A33] bg-[#121418] p-4 space-y-2.5"
          >
            <div className="text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
              {t.access.redeemTitle}
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={redeemCode}
                onChange={(e) => setRedeemCode(e.target.value)}
                placeholder={t.access.redeemCode}
                className="flex-1 border border-[#262A33] bg-[#0C0D10] px-2.5 py-1.5 font-mono text-xs uppercase text-[#EDEDEF]"
              />
              <button
                type="submit"
                className="bg-[#EDEDEF] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] cursor-pointer"
              >
                {t.access.redeemBtn}
              </button>
            </div>
            {redeemMsg && <div className="text-xs text-[#3D9970]">{redeemMsg}</div>}
          </form>
        </div>
      </div>
    </div>
  );
}
