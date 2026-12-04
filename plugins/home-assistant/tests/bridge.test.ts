import { describe, expect, test } from "bun:test";
import { createBridge, type NativeHost } from "../src/native/bridge";

const endpoint = { id: "ha_1", alias: "home", origin: "http://homeassistant.local:8123", label: "Home Assistant (homeassistant.local)", generation: "gen-1", testedAt: null, createdAt: "2026-01-01T00:00:00Z" };
function host(handler: (method: string, input: any) => unknown): NativeHost & { calls: Array<[string, any]> } {
  const calls: Array<[string, any]> = [];
  return { calls, async request(method, input) { calls.push([method, input]); return handler(method, input); }, subscribe: () => () => {} };
}

describe("workspace bridge", () => {
  test("inspect runs the read action for every entity, reports progress and waits for its output", async () => {
    let polls = 0;
    const phases: string[] = [];
    const fake = host((method) => {
      if (method === "action") return { run: { id: "run-1", status: "pending" }, created: true };
      if (method === "run") return { run: ++polls < 2 ? { id: "run-1", status: "pending" } : polls < 3 ? { id: "run-1", status: "running" } : { id: "run-1", status: "succeeded", output: { version: "2026.9.1" } } };
      throw new Error(method);
    });
    await expect(createBridge(fake, { pollMs: 1 }).inspect(endpoint, phase => phases.push(phase))).resolves.toEqual({ version: "2026.9.1" } as never);
    expect(fake.calls[0]).toEqual(["action", { actionId: "home.inspect", input: { endpointId: "ha_1", generation: "gen-1", limit: 5000 } }]);
    expect(phases).toEqual(["waiting", "running"]);
  });

  test("on/off and installs go through action.request; a declined approval is an error", async () => {
    const fake = host((method) => method === "action.request" ? { runId: "run-2" } : { run: { id: "run-2", status: "cancelled", error: null } });
    const bridge = createBridge(fake, { pollMs: 1 });
    await expect(bridge.switchEntity(endpoint, "light.desk", "turn_on")).rejects.toThrow("The request was not approved.");
    expect(fake.calls[0]).toEqual(["action.request", { actionId: "home.switch", input: { endpointId: "ha_1", generation: "gen-1", entityId: "light.desk", operation: "turn_on" } }]);
    await expect(bridge.installUpdate(endpoint, { entityId: "update.core", expectedVersion: "2026.12.0", backup: true })).rejects.toThrow("not approved");
    expect(fake.calls[2]).toEqual(["action.request", { actionId: "home.update.install", input: { endpointId: "ha_1", generation: "gen-1", entityId: "update.core", expectedVersion: "2026.12.0", backup: true } }]);
  });

  test("a failed or unknown write outcome surfaces the run's error", async () => {
    const failed = host((method) => method === "action.request" ? { runId: "r" } : { run: { id: "r", status: "failed", error: "The selected entity is unavailable." } });
    await expect(createBridge(failed, { pollMs: 1 }).switchEntity(endpoint, "light.desk", "turn_off")).rejects.toThrow("The selected entity is unavailable.");
    const unknown = host((method) => method === "action.request" ? { runId: "r" } : { run: { id: "r", status: "outcome_unknown", error: null } });
    await expect(createBridge(unknown, { pollMs: 1 }).switchEntity(endpoint, "light.desk", "turn_off")).rejects.toThrow("Refresh and check before trying again.");
  });

  test("an unwrapped or missing run is an error, not an endless poll", async () => {
    const fake = host((method) => method === "action" ? { run: { id: "run-3" } } : { id: "run-3", status: "succeeded" });
    await expect(createBridge(fake, { pollMs: 1 }).inspect(endpoint)).rejects.toThrow("Zoer returned no run for this request.");
  });

  test("the connection is the one endpoint of alias home", async () => {
    const fake = host((method) => method === "endpoints.list" ? { endpoints: [{ ...endpoint, id: "x", alias: "other" }, endpoint] } : method === "endpoints.remove" ? { removed: false } : { endpoint });
    const bridge = createBridge(fake);
    expect((await bridge.connection())?.id).toBe("ha_1");
    await bridge.connect({ origin: "http://homeassistant.local:8123", key: "k".repeat(20), label: "Home" });
    await bridge.test(endpoint);
    await bridge.replaceToken(endpoint, "t".repeat(20));
    expect(await bridge.disconnect(endpoint)).toBe(false);
    expect(fake.calls).toEqual([
      ["endpoints.list", { alias: "home" }],
      ["endpoints.add", { alias: "home", origin: "http://homeassistant.local:8123", key: "k".repeat(20), label: "Home" }],
      ["endpoints.test", { id: "ha_1" }],
      ["endpoints.rotateKey", { id: "ha_1", key: "t".repeat(20) }],
      ["endpoints.remove", { id: "ha_1" }],
    ]);
    expect(await createBridge(host(() => ({ endpoints: [] }))).connection()).toBeNull();
  });
});
