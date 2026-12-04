/**
 * `network.fetch` for a `runWorker()` handler. The SDK's WorkerContext has typed handles
 * for adapters, catalogs, databases and the rest, but not yet for `network.fetch`, so this
 * module supplies the line transport runWorker reads from and sends `network.fetch` host
 * calls over that same transport. runWorker only reads while one of its own handles is
 * waiting, and the handler awaits each call, so the two never read concurrently.
 * Remove this once `@zoer/plugin-sdk` exposes `context.network`.
 */
import { createInterface } from "node:readline";
import { RUNNER_PROTOCOL_VERSION, WorkerHostError, type RunnerRequest, type WorkerLineTransport } from "@zoer/plugin-sdk";
import type { NetworkEndpointAuth } from "@zoer/api-types";

export interface NetworkFetchInput {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  auth?: NetworkEndpointAuth;
}
export interface NetworkFetchResult { status: number; headers: Record<string, string>; body: string }

export function stdioLineTransport(): WorkerLineTransport {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
  return {
    async next() {
      const value = await lines.next();
      if (value.done) throw new WorkerHostError("Zoer host closed the worker protocol.", "host_closed");
      try { return JSON.parse(value.value); } catch { throw new WorkerHostError("Zoer host returned invalid JSON.", "invalid_host_response"); }
    },
    write(value) { process.stdout.write(`${JSON.stringify(value)}\n`); },
  };
}

/** Sends `network.fetch` over `transport`, rotating the run's network ticket. */
export function networkClient(transport: WorkerLineTransport, request: RunnerRequest) {
  let ticket = request.grants.network?.ticket;
  let sequence = 0;
  return {
    async fetch(input: NetworkFetchInput): Promise<NetworkFetchResult> {
      if (!ticket) throw new WorkerHostError("This action was not granted network access.", "resource_unbound");
      const requestId = `network-${++sequence}`;
      transport.write({
        protocolVersion: RUNNER_PROTOCOL_VERSION, kind: "host-call", requestId, method: "network.fetch",
        input: {
          ticket, url: input.url, method: input.method ?? "GET",
          ...(input.headers ? { headers: input.headers } : {}),
          ...(input.body !== undefined ? { bodyBase64: Buffer.from(input.body, "utf8").toString("base64") } : {}),
          ...(input.auth ? { auth: input.auth } : {}),
        },
      });
      const response = await transport.next() as { protocolVersion?: string; kind?: string; requestId?: string; ok?: boolean; result?: { status: number; headers?: Record<string, string>; bodyBase64?: string }; nextTicket?: string; error?: { code?: string; message?: string } };
      if (response?.kind !== "host-response" || response.requestId !== requestId || response.protocolVersion !== RUNNER_PROTOCOL_VERSION) {
        throw new WorkerHostError("Zoer host response did not match the request.", "invalid_host_response");
      }
      ticket = response.nextTicket;
      if (!response.ok || !response.result) throw new WorkerHostError(response.error?.message ?? "Network request failed.", response.error?.code ?? "network_failed");
      return { status: response.result.status, headers: response.result.headers ?? {}, body: Buffer.from(response.result.bodyBase64 ?? "", "base64").toString("utf8") };
    },
  };
}
