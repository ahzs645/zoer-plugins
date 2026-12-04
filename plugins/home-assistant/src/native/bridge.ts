/**
 * Every host call the workspace makes. Method names, action IDs and the endpoint alias stay
 * string literals (and first in each input object) so `bun run conformance` can check them
 * against the host's bridge and this plugin's manifest.
 */
import type { NativeEndpointResult, NativeEndpointsListResult, PluginEndpoint, PluginWorkspaceRun } from "@zoer/api-types";
import { MAX_ENTITY_LIMIT, type ChangeResult, type Overview, type SwitchOperation } from "../model";

/** What Zoer passes a packaged native workspace (frontend/src/plugins/native-workspace.ts). */
export type NativeHost = {
  request(method: string, input?: unknown): Promise<any>;
  subscribe(listener: (event: string, result: any) => void): () => void;
};

/** Where a run is: waiting in the queue or for the person's approval, or running in the worker. */
export type RunPhase = "waiting" | "running";

const TERMINAL = new Set(["succeeded", "failed", "cancelled", "outcome_unknown"]);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function createBridge(host: NativeHost, options: { pollMs?: number; timeoutMs?: number } = {}) {
  /** Polls a run until it ends; returns its output or throws its error. */
  async function waitRun(id: string, timeoutMs: number, onPhase?: (phase: RunPhase) => void): Promise<unknown> {
    const deadline = Date.now() + timeoutMs;
    let delay = options.pollMs ?? 500;
    for (;;) {
      // Zoer answers `run` with `{ run }` (GET /api/extensions/:id/workspace/runs/:runId).
      const answer = await host.request("run", { id }) as { run?: PluginWorkspaceRun } | undefined;
      const run = answer?.run;
      if (!run?.status) throw new Error("Zoer returned no run for this request.");
      if (TERMINAL.has(run.status)) {
        if (run.status === "succeeded") return run.output;
        if (run.status === "cancelled") throw new Error(run.error || "The request was not approved.");
        if (run.status === "outcome_unknown") throw new Error(run.error || "Zoer could not confirm whether Home Assistant received this action. Refresh and check before trying again.");
        throw new Error(run.error || run.statusReason || "The Home Assistant request failed.");
      }
      onPhase?.(run.status === "running" ? "running" : "waiting");
      if (Date.now() > deadline) throw new Error("Zoer is still working on this request. Refresh shortly to see its result.");
      await sleep(delay);
      delay = Math.min(Math.round(delay * 1.5), 3_000);
    }
  }
  const pin = (endpoint: PluginEndpoint) => ({ endpointId: endpoint.id, generation: endpoint.generation });
  const started = (answer: { runId?: string; run?: { id: string }; id?: string }) => {
    const runId = answer?.runId ?? answer?.run?.id ?? answer?.id;
    if (!runId) throw new Error("Zoer did not start the request.");
    return runId;
  };

  return {
    async connection(): Promise<PluginEndpoint | null> {
      const result = await host.request("endpoints.list", { alias: "home" }) as NativeEndpointsListResult;
      return result.endpoints.find(endpoint => endpoint.alias === "home") ?? null;
    },
    /** Zoer probes `/api/config` with the token before it stores anything. */
    async connect(input: { origin: string; key: string; label: string }): Promise<PluginEndpoint> {
      const result = await host.request("endpoints.add", { alias: "home", origin: input.origin, key: input.key, label: input.label }) as NativeEndpointResult;
      return result.endpoint;
    },
    /** Probes `/api/config` again with the stored token. */
    async test(endpoint: PluginEndpoint): Promise<PluginEndpoint> {
      const result = await host.request("endpoints.test", { id: endpoint.id }) as NativeEndpointResult;
      return result.endpoint;
    },
    /** Zoer asks the person to confirm, probes the new token, then replaces the stored one. */
    async replaceToken(endpoint: PluginEndpoint, key: string): Promise<PluginEndpoint> {
      const result = await host.request("endpoints.rotateKey", { id: endpoint.id, key }) as NativeEndpointResult;
      return result.endpoint;
    },
    /** Zoer asks the person to confirm, then deletes the stored token. */
    async disconnect(endpoint: PluginEndpoint): Promise<boolean> {
      const result = await host.request("endpoints.remove", { id: endpoint.id }) as { removed?: boolean };
      return result?.removed !== false;
    },
    /** Read action: runs without an approval card. The workspace asks for every entity so search works locally. */
    async inspect(endpoint: PluginEndpoint, onPhase?: (phase: RunPhase) => void): Promise<Overview> {
      const answer = await host.request("action", { actionId: "home.inspect", input: { ...pin(endpoint), limit: MAX_ENTITY_LIMIT } });
      return await waitRun(started(answer), options.timeoutMs ?? 180_000, onPhase) as Overview;
    },
    /** External write: Zoer shows its approval card and the run waits for the person. */
    async switchEntity(endpoint: PluginEndpoint, entityId: string, operation: SwitchOperation, onPhase?: (phase: RunPhase) => void): Promise<ChangeResult> {
      const answer = await host.request("action.request", { actionId: "home.switch", input: { ...pin(endpoint), entityId, operation } });
      return await waitRun(started(answer), 15 * 60_000, onPhase) as ChangeResult;
    },
    async installUpdate(endpoint: PluginEndpoint, input: { entityId: string; expectedVersion: string; backup: boolean }, onPhase?: (phase: RunPhase) => void): Promise<ChangeResult> {
      const answer = await host.request("action.request", { actionId: "home.update.install", input: { ...pin(endpoint), ...input } });
      return await waitRun(started(answer), 15 * 60_000, onPhase) as ChangeResult;
    },
  };
}

export type Bridge = ReturnType<typeof createBridge>;
