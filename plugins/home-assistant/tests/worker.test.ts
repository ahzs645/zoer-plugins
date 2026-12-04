import { describe, expect, test } from "bun:test";
import { runWorker, type RunnerRequest, type WorkerLineTransport } from "@zoer/plugin-sdk";
import { homeAction } from "../src/home";

const ORIGIN = "http://homeassistant.local:8123";
const endpoint = { id: "ha_1", origin: ORIGIN, label: "Home Assistant (homeassistant.local)", generation: "gen-1" };
function request(actionId: string, input: Record<string, unknown>, endpoints = [endpoint]): RunnerRequest {
  return {
    protocolVersion: "1", kind: "integration-action",
    plugin: { id: "home-assistant", version: "0.2.0" }, action: { id: actionId }, run: { id: "run-1" }, input,
    grants: { capabilities: ["network-egress"], databases: [], network: { ticket: "net-1", allowedHosts: [], maxRequests: 3, endpoints: [{ alias: "home", endpoints }] } },
  } as RunnerRequest;
}

type Answer = { ok: boolean; result?: unknown; error?: unknown };
const reply = (status: number, body: unknown): Answer => ({ ok: true, result: { status, headers: {}, bodyBase64: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)).toString("base64") } });

/** A fake Home Assistant behind the host's network.fetch: answers by method and path. */
function home(overrides: Partial<Record<string, Answer | (() => Answer)>> = {}, scenario: { latest?: string; features?: number } = {}) {
  const routes: Record<string, Answer | (() => Answer)> = {
    "GET /api/config": reply(200, { version: "2026.9.1", components: ["zha", "light"], latitude: 50, location_name: "Home" }),
    "GET /api/states": reply(200, [{ entity_id: "sensor.temperature", state: "20", attributes: { friendly_name: "Temperature", access_token: "not-public", latitude: 50 } }, { entity_id: "light.desk", state: "off", attributes: { friendly_name: "Desk" } }]),
    "GET /api/services": reply(200, [{ domain: "light", services: { turn_on: {}, turn_off: {} } }, { domain: "update", services: { install: {} } }]),
    "GET /api/states/light.desk": reply(200, { entity_id: "light.desk", state: "off", attributes: { friendly_name: "Desk" } }),
    "GET /api/states/update.firmware": () => reply(200, { entity_id: "update.firmware", state: "on", attributes: { friendly_name: "Firmware", latest_version: scenario.latest ?? "2.0", installed_version: "1.0", supported_features: scenario.features ?? 11 } }),
    "POST /api/services/light/turn_on": reply(200, []),
    "POST /api/services/update/install": reply(200, []),
    ...overrides,
  };
  return (call: any): Answer => {
    const key = `${call.input.method} ${new URL(call.input.url).pathname}`;
    const route = routes[key];
    if (!route) return reply(404, { message: "Not found" });
    return typeof route === "function" ? route() : route;
  };
}

/** Runs the worker through runWorker (and its network.fetch) against a fake host. */
async function run(req: RunnerRequest, answer: (call: any) => Answer) {
  const inbound: unknown[] = [req];
  const calls: any[] = [];
  const written: any[] = [];
  const transport: WorkerLineTransport = {
    async next() { return inbound.shift(); },
    write(value: any) {
      if (value.kind === "host-call") { calls.push(value); inbound.push({ protocolVersion: "1", kind: "host-response", requestId: value.requestId, nextTicket: `net-${calls.length + 1}`, ...answer(value) }); }
      else written.push(value);
    },
  };
  await runWorker(homeAction, transport);
  const requests = calls.map(call => ({ method: call.input.method, path: new URL(call.input.url).pathname, body: call.input.bodyBase64 ? JSON.parse(Buffer.from(call.input.bodyBase64, "base64").toString()) : undefined }));
  return { calls, requests, result: written[0] };
}
const writes = (requests: Array<{ method: string }>) => requests.filter(item => item.method === "POST");

describe("home.inspect", () => {
  test("reads config, states and services from the endpoint with endpoint auth and sanitizes them", async () => {
    const { calls, requests, result } = await run(request("home.inspect", {}), home());
    expect(requests.map(item => `${item.method} ${item.path}`)).toEqual(["GET /api/config", "GET /api/states", "GET /api/services"]);
    expect(calls[0]).toMatchObject({ method: "network.fetch", input: { ticket: "net-1", url: `${ORIGIN}/api/config`, headers: { accept: "application/json" }, auth: { type: "endpoint", endpointId: "ha_1", generation: "gen-1" } } });
    // Each call uses the ticket the previous response rotated to.
    expect(calls.map(call => call.input.ticket)).toEqual(["net-1", "net-2", "net-3"]);
    expect(calls[0].input.headers.authorization).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(result.output).toMatchObject({ version: "2026.9.1", entityCount: 2, integrations: ["zha"], services: ["light.turn_on", "light.turn_off", "update.install"], url: ORIGIN, matchedEntities: 2, truncated: false });
    expect(JSON.stringify(result.output)).not.toContain("not-public");
    expect(JSON.stringify(result.output)).not.toContain("latitude");
  });

  test("filters with query and pins the generation the caller saw", async () => {
    const { calls, result } = await run(request("home.inspect", { query: "desk", endpointId: "ha_1", generation: "gen-0" }), home());
    expect(result.output.entities.map((e: any) => e.entityId)).toEqual(["light.desk"]);
    expect(calls.every(call => call.input.auth.generation === "gen-0")).toBe(true);
  });

  test("refusals: no connection, a removed connection, a rejected token, a replaced token, a non-JSON answer", async () => {
    const none = await run(request("home.inspect", {}, []), () => { throw new Error("unexpected"); });
    expect([none.calls.length, none.result.error]).toEqual([0, { code: "endpoint_unbound", message: "Connect Home Assistant in its Zoer workspace first.", retryable: false }]);
    expect((await run(request("home.inspect", { endpointId: "ha_gone" }), home())).result.error).toMatchObject({ code: "endpoint_unbound" });
    expect((await run(request("home.inspect", {}), home({ "GET /api/config": reply(401, { message: "Unauthorized" }) }))).result.error)
      .toMatchObject({ code: "home_assistant_rejected", message: "Home Assistant rejected access. Check the token and account permissions." });
    expect((await run(request("home.inspect", {}), () => ({ ok: false, error: { code: "endpoint_changed", message: "The connection key changed." } }))).result.error).toMatchObject({ code: "endpoint_changed" });
    expect((await run(request("home.inspect", {}), home({ "GET /api/config": reply(200, "<html>") }))).result.error)
      .toMatchObject({ code: "home_assistant_invalid", message: "This address did not return a Home Assistant JSON response." });
    expect((await run(request("home.inspect", {}), home({ "GET /api/states": reply(200, { message: "x" }) }))).result.error).toMatchObject({ code: "home_assistant_invalid" });
  });
});

describe("home.switch", () => {
  test("re-reads the entity and the services, then calls the service once", async () => {
    const { requests, result } = await run(request("home.switch", { entityId: "light.desk", operation: "turn_on" }), home());
    expect(requests.map(item => `${item.method} ${item.path}`)).toEqual(["GET /api/states/light.desk", "GET /api/services", "POST /api/services/light/turn_on"]);
    expect(requests[2]!.body).toEqual({ entity_id: "light.desk" });
    expect(result.output).toEqual({
      submitted: true, entityId: "light.desk", operation: "turn_on", summary: "Turn on Desk (light.desk).",
      message: "Home Assistant accepted the action. Refresh to verify the resulting state or installed version; acceptance does not mean an update has finished.",
    });
  });

  test("refuses before any request when the input is not a supported change", async () => {
    for (const input of [{ entityId: "lock.front", operation: "turn_on" }, { entityId: "light.desk", operation: "toggle" }, { entityId: "light.desk" }]) {
      const { calls, result } = await run(request("home.switch", input), () => { throw new Error("unexpected"); });
      expect(calls).toHaveLength(0);
      expect(result.error.code).toBe("invalid_input");
    }
  });

  test("refuses without writing when the entity is gone or unavailable, or the service is not exposed", async () => {
    const gone = await run(request("home.switch", { entityId: "light.attic", operation: "turn_on" }), home());
    expect(gone.result.error).toMatchObject({ code: "entity_unavailable", message: "The selected entity is unavailable." });
    const unavailable = await run(request("home.switch", { entityId: "light.desk", operation: "turn_on" }), home({ "GET /api/states/light.desk": reply(200, { entity_id: "light.desk", state: "unavailable" }) }));
    expect(unavailable.result.error.code).toBe("entity_unavailable");
    const hidden = await run(request("home.switch", { entityId: "switch.pump", operation: "turn_off" }), home({ "GET /api/states/switch.pump": reply(200, { entity_id: "switch.pump", state: "on" }) }));
    expect(hidden.result.error).toMatchObject({ code: "service_unavailable", message: "Home Assistant does not expose this action." });
    for (const attempt of [gone, unavailable, hidden]) expect(writes(attempt.requests)).toHaveLength(0);
  });

  test("a failed service call is reported, never retried", async () => {
    let posts = 0;
    const lost = await run(request("home.switch", { entityId: "light.desk", operation: "turn_on" }), home({ "POST /api/services/light/turn_on": () => { posts++; return { ok: false, error: { code: "network_failed", message: "Connection reset." } }; } }));
    expect(posts).toBe(1);
    expect(lost.result.error.code).toBe("write_unverified");
    expect(lost.result.error.message).toContain("Zoer does not retry it.");
    const failed = await run(request("home.switch", { entityId: "light.desk", operation: "turn_on" }), home({ "POST /api/services/light/turn_on": reply(500, { message: "boom" }) }));
    expect(writes(failed.requests)).toHaveLength(1);
    expect(failed.result.error).toMatchObject({ code: "home_assistant_rejected", message: "Home Assistant returned HTTP 500. Refresh and check the entity before trying again." });
    const denied = await run(request("home.switch", { entityId: "light.desk", operation: "turn_on" }), home({ "POST /api/services/light/turn_on": { ok: false, error: { code: "endpoint_route_denied", message: "Route denied." } } }));
    expect(denied.result.error).toMatchObject({ code: "endpoint_route_denied" });
  });
});

describe("home.update.install", () => {
  test("installs exactly the expected version with the requested backup", async () => {
    const { requests, result } = await run(request("home.update.install", { entityId: "update.firmware", expectedVersion: "2.0", backup: true }), home());
    expect(requests.map(item => `${item.method} ${item.path}`)).toEqual(["GET /api/states/update.firmware", "GET /api/services", "POST /api/services/update/install"]);
    expect(requests[2]!.body).toEqual({ entity_id: "update.firmware", version: "2.0", backup: true });
    expect(result.output).toMatchObject({ submitted: true, operation: "install_update", summary: "Install 2.0 on Firmware. The device or Home Assistant may restart. Request the integration's supported backup." });
  });

  test("an operation field cannot turn an install into something else", async () => {
    const { requests } = await run(request("home.update.install", { entityId: "update.firmware", expectedVersion: "2.0", operation: "turn_on" }), home());
    expect(requests.at(-1)).toMatchObject({ method: "POST", path: "/api/services/update/install" });
  });

  test("refuses without writing when the offered version changed or a backup is unsupported", async () => {
    const moved = await run(request("home.update.install", { entityId: "update.firmware", expectedVersion: "2.0" }), home({}, { latest: "3.0" }));
    expect(moved.result.error).toMatchObject({ code: "update_not_ready", message: "This update is no longer ready at the selected version. Refresh and review it again." });
    const noBackup = await run(request("home.update.install", { entityId: "update.firmware", expectedVersion: "2.0", backup: true }), home({}, { features: 1 }));
    expect(noBackup.result.error).toMatchObject({ code: "backup_unsupported" });
    expect([...writes(moved.requests), ...writes(noBackup.requests)]).toHaveLength(0);
  });

  test("without SPECIFIC_VERSION the version is not sent; without a version the input is refused", async () => {
    const plain = await run(request("home.update.install", { entityId: "update.firmware", expectedVersion: "2.0" }), home({}, { features: 1 }));
    expect(plain.requests.at(-1)!.body).toEqual({ entity_id: "update.firmware" });
    const missing = await run(request("home.update.install", { entityId: "update.firmware" }), home());
    expect([missing.calls.length, missing.result.error.code]).toEqual([0, "invalid_input"]);
  });
});

test("an unknown action is refused", async () => {
  expect((await run(request("home.reboot", {}), home())).result.error).toMatchObject({ code: "invalid_request" });
});
