interface StatusBadgeProps {
  status: string;
  size?: "sm" | "md";
}

function getStatusClasses(status: string): {
  text: string;
  border: string;
  bg: string;
} {
  const upper = status.toUpperCase();
  if (
    upper === "PASS" ||
    upper === "OPTIMAL" ||
    upper === "FEASIBLE" ||
    upper === "STABLE"
  ) {
    return {
      text: "text-pass",
      border: "border-pass",
      bg: "bg-pass/[0.06]",
    };
  }
  if (upper === "WARN" || upper === "WARNING" || upper === "MODERATE_DRIFT") {
    return {
      text: "text-warn",
      border: "border-warn",
      bg: "bg-warn/[0.06]",
    };
  }
  if (
    upper === "FAIL" ||
    upper === "ERROR" ||
    upper === "BLOCKED" ||
    upper === "INFEASIBLE" ||
    upper === "HIGH_DRIFT"
  ) {
    return {
      text: "text-fail",
      border: "border-fail",
      bg: "bg-fail/[0.06]",
    };
  }
  return {
    text: "text-slate",
    border: "border-rule",
    bg: "bg-surface",
  };
}

export function StatusBadge({ status, size = "sm" }: StatusBadgeProps) {
  const palette = getStatusClasses(status);
  const padding = size === "md" ? "px-2.5 py-0.5 text-xs" : "px-2 py-0.5 text-[11px]";

  return (
    <span
      className={`inline-flex items-center rounded-sm border font-mono font-semibold uppercase tracking-[0.06em] ${padding} ${palette.border} ${palette.bg} ${palette.text}`}
    >
      {status}
    </span>
  );
}
