"use client";

import { useState } from "react";

interface CliCommandItem {
  id: string;
  label: string;
  command: string;
  note: string;
}

const CLI_COMMANDS: CliCommandItem[] = [
  {
    id: "audit",
    label: "01 AUDIT",
    command: "optiguard audit data/real/opsd/de_lu_raw_issues.json --strict",
    note: "Returns exit code 1 on FAIL when missing prices or schema breaks appear.",
  },
  {
    id: "solve",
    label: "02 SOLVE",
    command: "optiguard solve data/real/cvrplib/A-n32-k5.vrp --method ortools",
    note: "Runs pre-solve gate check, executes OR-Tools routing, and reports gap to BKS.",
  },
  {
    id: "drift",
    label: "03 DRIFT",
    command:
      "optiguard drift data/real/opsd/de_lu_summer_2020.json data/real/opsd/de_lu_winter_2020.json",
    note: "Computes demand PSI, renewable share shift, and optimal cost drift.",
  },
];

export function CliSnippet() {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  async function copyCommand(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((current) => (current === id ? null : current));
      }, 1500);
    } catch {
      setCopiedId(null);
    }
  }

  async function copyAll() {
    const joined = CLI_COMMANDS.map((item) => item.command).join("\n");
    await copyCommand("all", joined);
  }

  return (
    <section className="rounded-sm border border-rule bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule px-4 py-3">
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-muted">
            CLI Interface
          </p>
          <h2 className="text-sm font-semibold text-ink">
            Reproducible pipeline commands
          </h2>
        </div>
        <button
          type="button"
          onClick={copyAll}
          className="braun-switch inline-flex items-center gap-2 px-3 py-1.5 font-mono text-xs"
          data-active={copiedId === "all" ? "signal" : "false"}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              copiedId === "all" ? "bg-white" : "bg-signal"
            }`}
            aria-hidden="true"
          />
          {copiedId === "all" ? "COPIED ALL" : "COPY ALL"}
        </button>
      </div>

      <div className="divide-y divide-rule">
        {CLI_COMMANDS.map((item) => {
          const isCopied = copiedId === item.id;
          return (
            <div
              key={item.id}
              className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] font-semibold text-signal">
                    {item.label}
                  </span>
                  <span className="text-xs text-muted">{item.note}</span>
                </div>
                <pre className="overflow-x-auto rounded-sm border border-rule bg-chart px-3 py-2 font-mono text-xs text-ink">
                  <code>$ {item.command}</code>
                </pre>
              </div>
              <button
                type="button"
                onClick={() => copyCommand(item.id, item.command)}
                className="braun-switch shrink-0 self-start px-3 py-1.5 font-mono text-xs sm:self-center"
                data-active={isCopied ? "signal" : "false"}
                aria-label={`Copy ${item.id} command`}
              >
                {isCopied ? "COPIED" : "COPY"}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
