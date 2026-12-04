import { describe, expect, test } from "bun:test";
import { createBridge, type NativeHost } from "../src/native/bridge";

const endpoint = { id: "ep_1", alias: "workspace", origin: "https://b.a.workers.dev", label: "Board", generation: "gen-1", testedAt: null, createdAt: "2026-01-01T00:00:00Z" };
function host(handler: (method: string, input: any) => unknown): NativeHost & { calls: Array<[string, any]> } {
  const calls: Array<[string, any]> = [];
  return { calls, async request(method, input) { calls.push([method, input]); return handler(method, input); }, subscribe: () => () => {} };
}

describe("workspace bridge", () => {
  test("status runs the read action and waits for its output", async () => {
    let polls = 0;
    const fake = host((method) => {
      if (method === "action") return { run: { id: "run-1", status: "pending" }, created: true };
      // The host wraps the run, as GET /workspace/runs/:runId does.
      if (method === "run") return { run: ++polls < 2 ? { id: "run-1", status: "running" } : { id: "run-1", status: "succeeded", output: { queued: [] } } };
      throw new Error(method);
    });
    await expect(createBridge(fake, { pollMs: 1 }).readState(endpoint)).resolves.toEqual({ queued: [] } as never);
    expect(fake.calls[0]).toEqual(["action", { actionId: "transcription.status", input: { endpointId: "ep_1", generation: "gen-1" } }]);
  });

  test("settings and cancel go through action.request; a declined approval is an error", async () => {
    const fake = host((method) => method === "action.request" ? { runId: "run-2" } : { run: { id: "run-2", status: "cancelled", error: null } });
    const bridge = createBridge(fake, { pollMs: 1 });
    await expect(bridge.cancelJob(endpoint, "job_1")).rejects.toThrow("The request was not approved.");
    expect(fake.calls[0]).toEqual(["action.request", { actionId: "transcription.cancel", input: { endpointId: "ep_1", generation: "gen-1", jobId: "job_1" } }]);
  });

  test("an unwrapped or missing run is an error, not an endless poll", async () => {
    const fake = host((method) => method === "action" ? { run: { id: "run-3" } } : { id: "run-3", status: "succeeded" });
    await expect(createBridge(fake, { pollMs: 1 }).readState(endpoint)).rejects.toThrow("Zoer returned no run for this request.");
  });

  test("connections are endpoints of alias workspace", async () => {
    const fake = host((method) => method === "endpoints.list" ? { endpoints: [endpoint, { ...endpoint, id: "x", alias: "other" }] } : { endpoint });
    const bridge = createBridge(fake);
    expect((await bridge.listWorkspaces()).map(row => row.id)).toEqual(["ep_1"]);
    await bridge.addWorkspace({ origin: "https://b.a.workers.dev", key: "k", label: "Board" });
    expect(fake.calls[1]).toEqual(["endpoints.add", { alias: "workspace", origin: "https://b.a.workers.dev", key: "k", label: "Board" }]);
  });
});
