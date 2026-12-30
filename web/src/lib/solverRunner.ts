import type { GateInstance } from "./dataGate";
import {
  solveCvrpBrowser,
  solveOpsdBrowser,
  type BrowserCvrpCheckpoint,
  type BrowserSolveOutput,
} from "./browserSolver";
import type { SolverWorkerResponse } from "./solverWorker";

/** Yield helper following Modern Web Guidance break-up-long-tasks with Safari setTimeout fallback. */
async function yieldToMainThread(): Promise<void> {
  const g = globalThis as unknown as {
    scheduler?: { yield?: () => Promise<void> };
  };
  if (g.scheduler && typeof g.scheduler.yield === "function") {
    await g.scheduler.yield();
  } else {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

export interface BrowserSolverHandle {
  promise: Promise<BrowserSolveOutput>;
  cancel: () => void;
}

/** Run the browser combinatorial solver inside a bundled Web Worker with explicit error propagation. */
export function runBrowserSolverAsync(
  instance: GateInstance,
  budgetMs: number,
  onCheckpoint?: (cp: BrowserCvrpCheckpoint) => void
): BrowserSolverHandle {
  let cancelled = false;
  let activeWorker: Worker | null = null;

  if (typeof window !== "undefined" && typeof Worker !== "undefined") {
    try {
      const worker = new Worker(
        new URL("./solverWorker.ts", import.meta.url)
      );
      activeWorker = worker;

      const promise = new Promise<BrowserSolveOutput>((resolve, reject) => {
        const cleanup = () => {
          worker.terminate();
          if (activeWorker === worker) {
            activeWorker = null;
          }
        };

        worker.onmessage = (ev: MessageEvent<SolverWorkerResponse>) => {
          if (cancelled) return;
          const msg = ev.data;
          if (!msg || typeof msg !== "object") {
            cleanup();
            reject(new Error("Web Worker returned an invalid response."));
            return;
          }
          if (msg.type === "checkpoint") {
            if (onCheckpoint) onCheckpoint(msg.checkpoint);
          } else if (msg.type === "done") {
            cleanup();
            resolve(msg.result);
          } else if (msg.type === "error") {
            cleanup();
            reject(
              new Error(msg.message || "Web Worker solver execution failed.")
            );
          }
        };

        worker.onerror = (err: ErrorEvent) => {
          cleanup();
          if (cancelled) return;
          const detail =
            err.message ||
            (err.error instanceof Error ? err.error.message : "") ||
            "Web Worker failed to load or execute.";
          reject(new Error(detail));
        };

        worker.onmessageerror = () => {
          cleanup();
          if (cancelled) return;
          reject(new Error("Web Worker message deserialization failed."));
        };

        worker.postMessage({ instance, budgetMs });
      });

      return {
        promise,
        cancel: () => {
          cancelled = true;
          if (activeWorker) {
            activeWorker.terminate();
            activeWorker = null;
          }
        },
      };
    } catch {
      // Fallback to yielded main-thread execution below if worker instantiation fails
    }
  }

  const promise = (async (): Promise<BrowserSolveOutput> => {
    await yieldToMainThread();
    if (cancelled) {
      throw new Error("Solver cancelled.");
    }
    if (instance.domain === "opsd") {
      return solveOpsdBrowser(instance);
    }
    return solveCvrpBrowser(instance, Math.min(budgetMs, 600), onCheckpoint);
  })();

  return {
    promise,
    cancel: () => {
      cancelled = true;
    },
  };
}
