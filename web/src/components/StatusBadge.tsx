interface StatusBadgeProps {
  status: string;
  size?: "sm" | "md";
}

function getStatusColor(status: string): string {
  const upper = status.toUpperCase();
  if (
    upper === "PASS" ||
    upper === "OPTIMAL" ||
    upper === "FEASIBLE" ||
    upper === "STABLE"
  ) {
    return "text-forest";
  }
  if (
    upper === "WARN" ||
    upper === "WARNING" ||
    upper === "MODERATE_DRIFT" ||
    upper === "HIGH_DRIFT"
  ) {
    return "text-ochre";
  }
  if (
    upper === "FAIL" ||
    upper === "ERROR" ||
    upper === "BLOCKED" ||
    upper === "INFEASIBLE"
  ) {
    return "text-vermilion";
  }
  return "text-graphite";
}

export function StatusBadge({ status, size = "sm" }: StatusBadgeProps) {
  const color = getStatusColor(status);
  const textSize = size === "md" ? "text-xs" : "text-[11px]";

  return (
    <span
      className={`inline-flex items-center font-mono font-semibold uppercase tracking-[0.08em] ${textSize} ${color}`}
    >
      {status}
    </span>
  );
}
