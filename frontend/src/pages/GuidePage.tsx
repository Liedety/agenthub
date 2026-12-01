import { useEffect, useState } from "react";
import { apiRequest, getHubUrl } from "../api/client";
import type { NetworkAddress } from "../api/types";
import { CopyButton } from "../components/CopyButton";
import { useI18n } from "../i18n";

export function GuidePage() {
  const { t } = useI18n();
  const [addresses, setAddresses] = useState<NetworkAddress[]>([]);

  useEffect(() => {
    void apiRequest<{ addresses: NetworkAddress[] }>("/api/system/network-info")
      .then((res) => setAddresses(res.addresses))
      .catch(() => {});
  }, []);

  const primaryIp = addresses[0]?.ip || "<HUB_IP>";

  return (
    <div className="max-w-4xl space-y-4">
      <div className="border border-[#262A33] bg-[#121418] p-4">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-[#EDEDEF]">
          {t.guide.title}
        </h2>
        {addresses.length > 0 && (
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {addresses.map((a) => (
              <div
                key={a.ip}
                className="flex items-center justify-between border border-[#262A33] bg-[#0C0D10] px-3 py-2"
              >
                <div className="font-mono text-xs">
                  <span className="text-[#656B76]">{a.label}: </span>
                  <span className="text-[#EDEDEF]">{a.hub_url}</span>
                </div>
                <CopyButton text={a.hub_url} />
              </div>
            ))}
          </div>
        )}
      </div>

      {t.guide.sections.map((sec, idx) => {
        const renderedCode = sec.code.replaceAll("<HUB_IP>", primaryIp);
        return (
          <div key={idx} className="border border-[#262A33] bg-[#121418] p-4 space-y-2.5">
            <h3 className="text-xs font-semibold text-[#EDEDEF]">{sec.heading}</h3>
            <p className="text-xs leading-relaxed text-[#9A9FA8]">{sec.body}</p>
            <div className="border border-[#262A33] bg-[#0C0D10]">
              <div className="flex items-center justify-between border-b border-[#262A33] px-3 py-1.5">
                <span className="font-mono text-[11px] text-[#656B76]">
                  {getHubUrl()}
                </span>
                <CopyButton text={renderedCode} />
              </div>
              <pre className="overflow-x-auto p-3 font-mono text-xs text-[#EDEDEF]">
                {renderedCode}
              </pre>
            </div>
          </div>
        );
      })}
    </div>
  );
}
