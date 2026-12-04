/**
 * Every host call the workspace makes. Method names, action IDs and the endpoint alias
 * stay string literals so `bun run conformance` can check them against the host's bridge
 * and this plugin's manifest.
 */
import type { NativeEndpointResult, NativeEndpointsListResult, PluginEndpoint, PluginWorkspaceRun } from "@zoer/api-types";
import type { Settings, State } from "../model";

/** What Zoer passes a packaged native workspace (frontend/src/plugins/native-workspace.ts). */
export type NativeHost = {
  request(method: string, input?: unknown): Promise<any>;
  subscribe(listener: (event: string, result: any) => void): () => void;
};

const TERMINAL = new Set(["succeeded", "failed", "cancelled", "outcome_unknown"]);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function createBridge(host: NativeHost, options: { pollMs?: number; timeoutMs?: number } = {}) {
  /** Polls a run until it ends; returns its output or throws its error. */
  async function waitRun(id: string, timeoutMs = options.timeoutMs ?? 120_000): Promise<unknown> {
    const deadline = Date.now() + timeoutMs;
    let delay = options.pollMs ?? 400;
    for (;;) {
      // Zoer answers `run` with `{ run }` (GET /api/extensions/:id/workspace/runs/:runId).
      const answer = await host.request("run", { id }) as { run?: PluginWorkspaceRun } | undefined;
      const run = answer?.run;
      if (!run?.status) throw new Error("Zoer returned no run for this request.");
      if (TERMINAL.has(run.status)) {
        if (run.status === "succeeded") return run.output;
        if (run.status === "cancelled") throw new Error(run.error || "The request was not approved.");
        throw new Error(run.error || run.statusReason || "The transcription request failed.");
      }
      if (Date.now() > deadline) throw new Error("Zoer is still working on this request. Check again shortly.");
      await sleep(delay);
      delay = Math.min(Math.round(delay * 1.5), 3_000);
    }
  }
  const pin = (endpoint: PluginEndpoint) => ({ endpointId: endpoint.id, generation: endpoint.generation });

  return {
    async listWorkspaces(): Promise<PluginEndpoint[]> {
      const result = await host.request("endpoints.list", { alias: "workspace" }) as NativeEndpointsListResult;
      return result.endpoints.filter(endpoint => endpoint.alias === "workspace");
    },
    /** Zoer probes the broker's `status` with the key before it stores anything. */
    async addWorkspace(input: { origin: string; key: string; label: string }): Promise<PluginEndpoint> {
      const result = await host.request("endpoints.add", { alias: "workspace", origin: input.origin, key: input.key, label: input.label }) as NativeEndpointResult;
      return result.endpoint;
    },
    /** Zoer asks the user to confirm, then deletes the stored key. */
    async removeWorkspace(id: string): Promise<boolean> {
      const result = await host.request("endpoints.remove", { id }) as { removed?: boolean };
      return result?.removed !== false;
    },
    /** Read action: runs without an approval card. */
    async readState(endpoint: PluginEndpoint): Promise<State> {
      const started = await host.request("action", { actionId: "transcription.status", input: pin(endpoint) }) as { run?: { id: string }; id?: string };
      const runId = started.run?.id ?? started.id;
      if (!runId) throw new Error("Zoer did not start the status request.");
      return await waitRun(runId) as State;
    },
    /** External write: Zoer shows its approval card and the run waits for the user. */
    async saveSettings(endpoint: PluginEndpoint, settings: Settings) {
      const { runId } = await host.request("action.request", { actionId: "transcription.settings", input: { ...pin(endpoint), settings } }) as { runId: string };
      return waitRun(runId, 15 * 60_000);
    },
    async cancelJob(endpoint: PluginEndpoint, jobId: string) {
      const { runId } = await host.request("action.request", { actionId: "transcription.cancel", input: { ...pin(endpoint), jobId } }) as { runId: string };
      return waitRun(runId, 15 * 60_000);
    },
  };
}

export type Bridge = ReturnType<typeof createBridge>;
