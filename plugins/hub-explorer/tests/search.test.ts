import { describe, expect, test } from "bun:test";
import { runWorker, type RunnerRequest } from "@zoer/plugin-sdk";
import { search } from "../src/search";

function request(actionId: string, input: unknown, adapters: RunnerRequest["grants"]["adapters"] = [{ alias: "hub", ticket: "ticket-1", operations: ["models.list", "datasets.list"] }]): RunnerRequest {
  return {
    protocolVersion: "1", kind: "integration-action",
    plugin: { id: "hub-explorer", version: "0.1.1" }, action: { id: actionId }, run: { id: "run-1" }, input,
    grants: { capabilities: ["runtime-resources"], databases: [], adapters },
  } as RunnerRequest;
}

/** Runs the worker against a fake host that answers adapter calls with `answer`. */
async function run(req: RunnerRequest, answer: (call: any) => unknown) {
  const inbound: unknown[] = [req];
  const calls: any[] = [];
  const written: any[] = [];
  await runWorker(search, {
    async next() { return inbound.shift(); },
    write(value: any) {
      if (value.kind === "host-call") { calls.push(value); inbound.push(answer(value)); }
      else written.push(value);
    },
  });
  return { calls, result: written[0] };
}
const ok = (call: any, result: unknown) => ({ protocolVersion: "1", kind: "host-response", requestId: call.requestId, ok: true, result, nextTicket: "ticket-2" });

describe("hub-explorer search worker", () => {
  test("models.search calls models.list through the hub adapter and keeps id, downloads and likes", async () => {
    const { calls, result } = await run(request("models.search", { search: "whisper", limit: 2 }), call => ok(call, [
      { modelId: "openai/whisper-small", downloads: "12", likes: 3, pipeline_tag: "asr" },
      { id: "openai/whisper-base" },
    ]));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "adapter.invoke", input: { alias: "hub", ticket: "ticket-1", operation: "models.list", args: { search: "whisper", limit: 2 } } });
    expect(result).toEqual({ protocolVersion: "1", runId: "run-1", ok: true, output: { rows: [
      { id: "openai/whisper-small", downloads: 12, likes: 3 },
      { id: "openai/whisper-base", downloads: 0, likes: 0 },
    ] } });
  });

  test("datasets.search defaults the query, reads a { datasets } answer and caps rows at 50", async () => {
    const many = Array.from({ length: 60 }, (_, index) => ({ id: `d${index}` }));
    const { calls, result } = await run(request("datasets.search", {}), call => ok(call, { datasets: many }));
    expect(calls[0].input).toMatchObject({ operation: "datasets.list", args: { search: "", limit: 5 } });
    expect(result.output.rows).toHaveLength(50);
  });

  test("a missing adapter grant fails without calling the host", async () => {
    const { calls, result } = await run(request("models.search", {}, []), () => { throw new Error("unexpected host call"); });
    expect(calls).toHaveLength(0);
    expect(result).toEqual({ protocolVersion: "1", runId: "run-1", ok: false, error: { code: "adapter_failed", message: "Connect and grant a Hugging Face adapter in Settings → Adapters.", retryable: false } });
  });

  test("adapter errors and unexpected answers are adapter_failed", async () => {
    const denied = await run(request("models.search", {}), call => ({ protocolVersion: "1", kind: "host-response", requestId: call.requestId, ok: false, error: { code: "adapter_denied", message: "Operation not granted." } }));
    expect(denied.result.error).toEqual({ code: "adapter_failed", message: "Operation not granted.", retryable: false });
    const odd = await run(request("models.search", {}), call => ok(call, { models: "nope" }));
    expect(odd.result.error).toEqual({ code: "adapter_failed", message: "Unexpected Hub result.", retryable: false });
  });
});
