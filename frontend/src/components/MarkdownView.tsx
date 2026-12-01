import React from "react";

function renderInline(text: string): React.ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return (
        <code
          key={idx}
          className="border border-[#262A33] bg-[#191C22] px-1 py-0.5 font-mono text-[12px] text-[#EDEDEF]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-[#EDEDEF]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export function MarkdownView({ content }: { content: string }) {
  const lines = (content || "").split(/\r?\n/);
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith("```")) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      elements.push(
        <pre
          key={`code-${i}`}
          className="my-2 overflow-x-auto border border-[#262A33] bg-[#0C0D10] p-3 font-mono text-[12px] text-[#EDEDEF]"
        >
          {codeLines.join("\n")}
        </pre>
      );
      i += 1;
      continue;
    }

    if (line.startsWith("### ")) {
      elements.push(
        <h3 key={i} className="mt-4 mb-1.5 text-sm font-semibold text-[#EDEDEF]">
          {renderInline(line.slice(4))}
        </h3>
      );
    } else if (line.startsWith("## ")) {
      elements.push(
        <h2
          key={i}
          className="mt-5 mb-2 border-b border-[#262A33] pb-1 text-base font-semibold text-[#EDEDEF]"
        >
          {renderInline(line.slice(3))}
        </h2>
      );
    } else if (line.startsWith("# ")) {
      elements.push(
        <h1 key={i} className="mt-4 mb-2 text-lg font-semibold text-[#EDEDEF]">
          {renderInline(line.slice(2))}
        </h1>
      );
    } else if (/^\s*[-*]\s+/.test(line)) {
      elements.push(
        <div key={i} className="flex gap-2 pl-2 text-[#C8CCD4]">
          <span className="text-[#656B76]">-</span>
          <span>{renderInline(line.replace(/^\s*[-*]\s+/, ""))}</span>
        </div>
      );
    } else if (!line.trim()) {
      elements.push(<div key={i} className="h-2" />);
    } else {
      elements.push(
        <p key={i} className="text-[#C8CCD4]">
          {renderInline(line)}
        </p>
      );
    }

    i += 1;
  }

  return <div className="space-y-1 text-[13px] leading-relaxed">{elements}</div>;
}
