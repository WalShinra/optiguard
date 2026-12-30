import type { GateInstance } from "./dataGate";
import {
  solveCvrpBrowser,
  solveOpsdBrowser,
  type BrowserCvrpCheckpoint,
  type BrowserSolveOutput,
} from "./browserSolver";

export interface SolverWorkerRequest {
  instance: GateInstance;
  budgetMs: number;
}

export type SolverWorkerResponse =
  | { type: "checkpoint"; checkpoint: BrowserCvrpCheckpoint }
  | { type: "done"; result: BrowserSolveOutput }
  | { type: "error"; message: string };

interface WorkerGlobalLike {
  onmessage: ((ev: MessageEvent<SolverWorkerRequest>) => void) | null;
  postMessage: (msg: SolverWorkerResponse) => void;
}

const workerScope = self as unknown as WorkerGlobalLike;

workerScope.onmessage = (ev: MessageEvent<SolverWorkerRequest>) => {
  try {
    const { instance, budgetMs } = ev.data;
    if (!instance) {
      throw new Error("Web Worker received an empty solver payload.");
    }
    if (instance.domain === "opsd") {
      const result = solveOpsdBrowser(instance);
      workerScope.postMessage({ type: "done", result });
    } else if (instance.domain === "cvrp") {
      const result = solveCvrpBrowser(instance, budgetMs, (checkpoint) => {
        workerScope.postMessage({ type: "checkpoint", checkpoint });
      });
      workerScope.postMessage({ type: "done", result });
    } else {
      throw new Error("Unsupported domain in browser solver worker.");
    }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : String(err || "Unknown worker error");
    workerScope.postMessage({ type: "error", message });
  }
};
