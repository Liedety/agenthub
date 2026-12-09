import { useEffect, useState } from "react";
import { Shield, Trash2, Users } from "lucide-react";
import { ApiError, apiRequest } from "../api/client";
import type { AccountItem } from "../api/types";
import { useI18n } from "../i18n";
import { formatRelativeTime } from "../lib/platform";

interface Props {
  onSelfDeleted: () => void;
}

export function AccountsPanel({ onSelfDeleted }: Props) {
  const { lang, t } = useI18n();
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      const rows = await apiRequest<AccountItem[]>("/api/users");
      setAccounts(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load accounts");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const adminCount = accounts.filter((a) => a.is_admin).length;

  const handleConfirmDelete = async (e: React.FormEvent, acc: AccountItem) => {
    e.preventDefault();
    if (!password) return;
    setError("");
    setBusy(true);
    try {
      const res = await apiRequest<{
        deleted: boolean;
        self_deleted: boolean;
        remaining_users: number;
      }>(`/api/users/${acc.id}/delete`, {
        method: "POST",
        body: JSON.stringify({ password }),
      });
      setDeleteTargetId(null);
      setPassword("");
      if (res.self_deleted) {
        onSelfDeleted();
        return;
      }
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setError(t.accounts.wrongPassword);
      } else {
        setError(err instanceof Error ? err.message : "Failed to delete account");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border border-[#262A33] bg-[#121418] p-4 space-y-3">
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#EDEDEF]">
        <Users className="h-3.5 w-3.5" strokeWidth={1.5} />
        {t.accounts.title} ({accounts.length})
      </div>
      <p className="text-xs leading-relaxed text-[#9A9FA8]">{t.accounts.subtitle}</p>

      {error && (
        <div className="border border-[#B84A4A] bg-[#0C0D10] px-3 py-2 text-xs text-[#B84A4A]">
          {error}
        </div>
      )}

      {loading ? (
        <div className="font-mono text-xs text-[#656B76]">{t.common.loading}</div>
      ) : accounts.length === 0 ? (
        <div className="text-xs text-[#656B76]">{t.accounts.noAccounts}</div>
      ) : (
        <div className="space-y-2">
          {accounts.map((acc) => {
            const isLastBlockedAdmin = acc.is_admin && adminCount <= 1 && accounts.length > 1;
            const confirming = deleteTargetId === acc.id;

            return (
              <div key={acc.id} className="border border-[#262A33] bg-[#0C0D10] p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-[#EDEDEF]">
                        {acc.display_name}
                      </span>
                      <span className="font-mono text-[11px] text-[#9A9FA8]">
                        @{acc.username}
                      </span>
                      {acc.is_admin && (
                        <span className="inline-flex items-center gap-1 border border-[#262A33] bg-[#191C22] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#EDEDEF]">
                          <Shield className="h-2.5 w-2.5" strokeWidth={1.5} />
                          {t.accounts.adminBadge}
                        </span>
                      )}
                      {acc.is_me && (
                        <span className="border border-[#3D9970] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#3D9970]">
                          {t.accounts.youBadge}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-[#656B76]">
                      {acc.project_count} {t.accounts.projectsCount} · {acc.agent_count}{" "}
                      {t.accounts.agentsCount}
                      {acc.created_at ? ` · ${formatRelativeTime(acc.created_at, lang)}` : ""}
                    </div>
                  </div>

                  {!confirming && (
                    <button
                      type="button"
                      disabled={isLastBlockedAdmin}
                      title={isLastBlockedAdmin ? t.accounts.lastAdminHint : undefined}
                      onClick={() => {
                        setError("");
                        setPassword("");
                        setDeleteTargetId(acc.id);
                      }}
                      className="inline-flex items-center gap-1 border border-[#262A33] bg-[#191C22] px-2.5 py-1 text-xs text-[#B84A4A] hover:border-[#B84A4A] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" strokeWidth={1.5} />
                      {t.accounts.deleteBtn}
                    </button>
                  )}
                </div>

                {isLastBlockedAdmin && (
                  <div className="text-[11px] text-[#656B76]">{t.accounts.lastAdminHint}</div>
                )}

                {confirming && (
                  <form
                    onSubmit={(e) => void handleConfirmDelete(e, acc)}
                    className="flex flex-wrap items-center gap-2 border-t border-[#262A33] pt-2.5"
                  >
                    <input
                      type="password"
                      required
                      autoFocus
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={t.accounts.passwordPrompt}
                      className="min-w-[180px] flex-1 border border-[#262A33] bg-[#121418] px-2.5 py-1.5 text-xs text-[#EDEDEF] placeholder-[#656B76] focus:border-[#3A404D] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busy || !password}
                      className="border border-[#B84A4A] bg-[#B84A4A] px-3 py-1.5 text-xs font-semibold text-[#0C0D10] disabled:opacity-50 cursor-pointer"
                    >
                      {t.accounts.confirmDeleteBtn}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setDeleteTargetId(null);
                        setPassword("");
                        setError("");
                      }}
                      className="border border-[#262A33] bg-[#191C22] px-2.5 py-1.5 text-xs text-[#9A9FA8] cursor-pointer"
                    >
                      {t.common.cancel}
                    </button>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
