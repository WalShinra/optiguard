"use client";

import { useState } from "react";

interface CliCommandItem {
  id: string;
  step: string;
  command: string;
  note: string;
}

const CLI_COMMANDS: CliCommandItem[] = [
  {
    id: "audit",
    step: "01 · AUDIT",
    command: "optiguard audit data/real/opsd/de_lu_raw_issues.json --strict",
    note: "Exits with code 1 when missing prices or schema breaks appear.",
  },
  {
    id: "solve",
    step: "02 · SOLVE",
    command: "optiguard solve data/real/cvrplib/A-n32-k5.vrp --method ortools",
    note: "Runs the pre-solve gate, invokes OR-Tools, and prints gap to BKS.",
  },
  {
    id: "drift",
    step: "03 · DRIFT",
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
    <section
      aria-label="CLI reproduction commands"
      className="border-t border-ink pt-10"
    >
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-2">
          <h2 className="font-serif text-2xl font-normal text-ink">
            CLI Reproduction
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-graphite">
            Re-run the exact pipeline from local datasets.
          </p>
          <button
            type="button"
            onClick={copyAll}
            className="mt-4 font-mono text-[11px] font-medium text-cobalt hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cobalt"
          >
            {copiedId === "all" ? "Copied all commands" : "Copy all commands →"}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-3 lg:col-span-10">
          {CLI_COMMANDS.map((item) => {
            const isCopied = copiedId === item.id;
            return (
              <div
                key={item.id}
                className="flex min-w-0 flex-col justify-between gap-3 border-t border-ink/15 pt-4 md:border-l md:border-t-0 md:border-ink/20 md:pl-5 md:pt-0"
              >
                <div className="min-w-0 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-cobalt">
                      {item.step}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyCommand(item.id, item.command)}
                      aria-label={`Copy ${item.id} command`}
                      className="font-mono text-[10px] uppercase tracking-[0.08em] text-graphite transition-colors hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
                    >
                      {isCopied ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <div
                    tabIndex={0}
                    aria-label={`${item.id} CLI command`}
                    className="overflow-x-auto pb-1 font-mono text-[11px] leading-relaxed text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
                  >
                    <code className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                      <span className="select-none text-graphite">$</span>
                      {item.command.split(" ").map((token, idx) => (
                        <span
                          key={`${item.id}-tok-${idx}`}
                          className="whitespace-nowrap"
                        >
                          {token}
                        </span>
                      ))}
                    </code>
                  </div>
                </div>
                <p className="text-xs leading-relaxed text-graphite">
                  {item.note}
                </p>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
