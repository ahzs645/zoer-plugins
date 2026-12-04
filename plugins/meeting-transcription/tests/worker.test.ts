import { describe, expect, test } from "bun:test";
import { runWorker, type RunnerRequest, type WorkerLineTransport } from "@zoer/plugin-sdk";
import { transcriptionAction } from "../src/broker";
import { networkClient } from "../src/worker-network";

const endpoint = { id: "ep_1", origin: "https://broker.account.workers.dev", label: "Board", generation: "gen-1" };
function request(actionId: string, input: Record<string, unknown>, endpoints = [endpoint]): RunnerRequest {
  return {
    protocolVersion: "1", kind: "integration-action",
    plugin: { id: "meeting-transcription", version: "0.2.0" }, action: { id: actionId }, run: { id: "run-1" }, input,
    grants: { capabilities: ["network-egress"], databases: [], network: { ticket: "net-1", allowedHosts: ["workers.dev"], maxRequests: 1, endpoints: [{ alias: "workspace", endpoints }] } },
  } as RunnerRequest;
}

/** Runs the real worker wiring (runWorker + network client on one transport) against a fake host. */
async function run(req: RunnerRequest, answer: (call: any) => { ok: boolean; result?: unknown; error?: unknown }) {
  const inbound: unknown[] = [req];
  const calls: any[] = [];
  const written: any[] = [];
  const transport: WorkerLineTransport = {
    async next() { return inbound.shift(); },
    write(value: any) {
      if (value.kind === "host-call") { calls.push(value); inbound.push({ protocolVersion: "1", kind: "host-response", requestId: value.requestId, nextTicket: "net-2", ...answer(value) }); }
      else written.push(value);
    },
  };
  await runWorker(context => transcriptionAction(networkClient(transport, context.request))(context), transport);
  return { calls, result: written[0], body: calls[0] ? JSON.parse(Buffer.from(calls[0].input.bodyBase64, "base64").toString()) : undefined };
}
const reply = (status: number, body: unknown) => ({ ok: true, result: { status, headers: {}, bodyBase64: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)).toString("base64") } });

describe("meeting-transcription worker", () => {
  test("status POSTs { operation, data } to the broker with endpoint auth and returns its state", async () => {
    const state = { protocol: 1, connection: { name: "Board", enabled: true, heartbeatAt: 1, settings: {}, capabilities: null }, queued: [], running: [], recent: [] };
    const { calls, result, body } = await run(request("transcription.status", { endpointId: "ep_1" }), () => reply(200, state));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "network.fetch", input: {
      ticket: "net-1", url: "https://broker.account.workers.dev/meeting-transcription", method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      auth: { type: "endpoint", endpointId: "ep_1", generation: "gen-1" },
    } });
    expect(calls[0].input.headers.authorization).toBeUndefined();
    expect(body).toEqual({ operation: "status", data: {} });
    expect(result).toEqual({ protocolVersion: "1", runId: "run-1", ok: true, output: state });
  });

  test("settings and cancel send only their data, pinned to the generation the UI saw", async () => {
    const settings = { model: "small", language: "auto", device: "cpu", batchSize: 4, diarize: false };
    const saved = await run(request("transcription.settings", { endpointId: "ep_1", generation: "gen-0", settings }), () => reply(200, { ok: true }));
    expect(saved.body).toEqual({ operation: "settings", data: { settings } });
    expect(saved.calls[0].input.auth).toEqual({ type: "endpoint", endpointId: "ep_1", generation: "gen-0" });
    const cancelled = await run(request("transcription.cancel", { endpointId: "ep_1", jobId: "job_9" }), () => reply(200, { ok: true }));
    expect(cancelled.body).toEqual({ operation: "cancel", data: { jobId: "job_9" } });
  });

  test("an endpoint the user removed fails before any request", async () => {
    const { calls, result } = await run(request("transcription.status", { endpointId: "ep_gone" }), () => { throw new Error("unexpected"); });
    expect(calls).toHaveLength(0);
    expect(result.error).toMatchObject({ code: "endpoint_unbound" });
  });

  test("broker refusals, host refusals and unreadable answers fail clearly", async () => {
    expect((await run(request("transcription.status", { endpointId: "ep_1" }), () => reply(401, {}))).result.error)
      .toEqual({ code: "broker_rejected", message: "Societyer rejected the request. Check that the connection is enabled and the pairing key is current.", retryable: false });
    expect((await run(request("transcription.cancel", { endpointId: "ep_1", jobId: "j" }), () => ({ ok: false, error: { code: "endpoint_route_denied", message: "Route denied." } }))).result.error)
      .toMatchObject({ code: "endpoint_route_denied" });
    expect((await run(request("transcription.status", { endpointId: "ep_1" }), () => reply(200, "<html>"))).result.error).toMatchObject({ code: "broker_invalid" });
    expect((await run(request("transcription.status", { endpointId: "ep_1" }), () => reply(200, [1]))).result.error).toMatchObject({ code: "broker_invalid" });
  });

  test("an action without a network grant is refused", async () => {
    const req = request("transcription.status", { endpointId: "ep_1" });
    delete (req.grants as { network?: unknown }).network;
    expect((await run(req, () => { throw new Error("unexpected"); })).result.error).toMatchObject({ code: "endpoint_unbound" });
  });
});
