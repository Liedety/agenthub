import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyText } from "../lib/platform";
import { useI18n } from "../i18n";

interface Props {
  text: string;
  label?: string;
  className?: string;
}

export function CopyButton({ text, label, className = "" }: Props) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={`inline-flex items-center gap-1.5 border border-[#262A33] bg-[#191C22] px-2.5 py-1 text-xs font-medium text-[#EDEDEF] hover:border-[#3A404D] hover:bg-[#20242C] transition-colors cursor-pointer ${className}`}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-[#3D9970]" strokeWidth={1.75} />
      ) : (
        <Copy className="h-3.5 w-3.5 text-[#9A9FA8]" strokeWidth={1.5} />
      )}
      <span>{copied ? t.common.copied : label || t.common.copy}</span>
    </button>
  );
}
