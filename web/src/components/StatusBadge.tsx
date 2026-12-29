interface StatusBadgeProps {
  status: string;
  size?: "sm" | "md";
}

function getStatusClasses(status: string): {
  text: string;
  dot: string;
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
      dot: "bg-pass",
      border: "border-pass/40",
      bg: "bg-pass/[0.06]",
    };
  }
  if (upper === "WARN" || upper === "WARNING" || upper === "MODERATE_DRIFT") {
    return {
      text: "text-warn",
      dot: "bg-warn",
      border: "border-warn/40",
      bg: "bg-warn/[0.07]",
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
      dot: "bg-fail",
      border: "border-fail/40",
      bg: "bg-fail/[0.06]",
    };
  }
  return {
    text: "text-muted",
    dot: "bg-muted",
    border: "border-rule",
    bg: "bg-canvas",
  };
}

export function StatusBadge({ status, size = "sm" }: StatusBadgeProps) {
  const palette = getStatusClasses(status);
  const padding = size === "md" ? "px-2.5 py-1 text-xs" : "px-2 py-0.5 text-[11px]";

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-sm border font-mono font-medium uppercase tracking-wider ${padding} ${palette.border} ${palette.bg} ${palette.text}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${palette.dot}`} aria-hidden="true" />
      {status}
    </span>
  );
}
