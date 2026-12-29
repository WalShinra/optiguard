"use client";

import { useState } from "react";

interface CliCommandItem {
  id: string;
  stage: string;
  command: string;
  note: string;
}

const CLI_COMMANDS: CliCommandItem[] = [
  {
    id: "audit",
    stage: "AUDIT",
    command: "optiguard audit data/real/opsd/de_lu_raw_issues.json --strict",
    note: "Exits with code 1 when missing prices or schema breaks appear.",
  },
  {
    id: "solve",
    stage: "SOLVE",
    command: "optiguard solve data/real/cvrplib/A-n32-k5.vrp --method ortools",
    note: "Runs the pre-solve gate, invokes OR-Tools, and prints gap to BKS.",
  },
  {
    id: "drift",
    stage: "DRIFT",
    command:
      "optiguard drift data/real/opsd/de_lu_summer_2020.json data/real/opsd/de_lu_winter_2020.json",
    note: "Reports demand PSI, renewable share delta, and optimal cost shift.",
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
    <section aria-label="CLI commands" className="border-t-2 border-rule-heavy pt-5">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="font-serif text-xl font-medium text-ink">
            CLI Reproduction
          </h2>
          <span className="font-mono text-xs text-slate">
            Same pipeline from local datasets
          </span>
        </div>
        <button
          type="button"
          onClick={copyAll}
          className="lab-control px-3 py-1 font-mono text-xs font-medium"
          data-active={copiedId === "all" ? "accent" : "false"}
        >
          {copiedId === "all" ? "COPIED ALL" : "COPY ALL"}
        </button>
      </div>

      <div className="divide-y divide-rule border-y border-rule">
        {CLI_COMMANDS.map((item) => {
          const isCopied = copiedId === item.id;
          return (
            <div
              key={item.id}
              className="grid gap-2 py-2.5 md:grid-cols-[84px_1fr_auto] md:items-center md:gap-4"
            >
              <span className="font-mono text-xs font-semibold tracking-wider text-accent">
                {item.stage}
              </span>
              <div className="min-w-0 space-y-1">
                <pre className="overflow-x-auto bg-surface px-2.5 py-1.5 font-mono text-xs text-ink">
                  <code>$ {item.command}</code>
                </pre>
                <p className="text-xs text-slate">{item.note}</p>
              </div>
              <button
                type="button"
                onClick={() => copyCommand(item.id, item.command)}
                className="lab-control shrink-0 self-start px-2.5 py-1 font-mono text-[11px] font-medium md:self-center"
                data-active={isCopied ? "accent" : "false"}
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
