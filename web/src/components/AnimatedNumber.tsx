"use client";

import { useEffect, useRef, useState } from "react";

interface AnimatedNumberProps {
  value: number | null;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  fallback?: string;
  durationMs?: number;
  className?: string;
}

export function AnimatedNumber({
  value,
  decimals = 0,
  prefix = "",
  suffix = "",
  fallback = "BLOCKED",
  durationMs = 240,
  className = "",
}: AnimatedNumberProps) {
  const [display, setDisplay] = useState<number | null>(value);
  const previousRef = useRef<number | null>(value);

  useEffect(() => {
    if (value === null) {
      previousRef.current = null;
      setDisplay(null);
      return;
    }

    const startVal = previousRef.current ?? value;
    previousRef.current = value;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (prefersReduced || Math.abs(value - startVal) < 1e-9) {
      setDisplay(value);
      return;
    }

    let rafId = 0;
    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      // Fast mechanical deceleration without overshoot
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(startVal + (value - startVal) * eased);
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [value, durationMs]);

  if (display === null) {
    return <span className={`font-mono tabular-nums ${className}`}>{fallback}</span>;
  }

  const formatted = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(display);

  return (
    <span className={`font-mono tabular-nums ${className}`}>
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
}
