const DOT_COLORS: Record<string, string> = {
  done: "#3D9970",
  online: "#3D9970",
  ready: "#EDEDEF",
  in_progress: "#7A8EA8",
  busy: "#B8862D",
  dispatched: "#B8862D",
  in_review: "#B8862D",
  blocked: "#B84A4A",
  failed: "#B84A4A",
  cancelled: "#656B76",
  backlog: "#656B76",
  offline: "#656B76",
};

export function StatusBadge({ status }: { status: string }) {
  const dot = DOT_COLORS[status] || "#656B76";
  return (
    <span className="inline-flex items-center gap-1.5 border border-[#262A33] bg-[#121418] px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider text-[#9A9FA8]">
      <span
        className="inline-block h-1.5 w-1.5 rounded-full"
        style={{ backgroundColor: dot }}
      />
      {status}
    </span>
  );
}
