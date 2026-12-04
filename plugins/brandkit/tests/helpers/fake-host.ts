/**
 * Runs the worker through runWorker against an in-memory Zoer: the catalog host calls
 * (catalog.read / commit / file.read / file.write) of one person's catalog, and network.fetch.
 */
import { createHash, randomUUID } from "node:crypto";
import { runWorker, type RunnerRequest, type WorkerLineTransport } from "@zoer/plugin-sdk";
import { brandkitAction } from "../../src/actions";

export interface FakeRecord { id: string; kind: string; title: string; data: Record<string, unknown> }
export interface FakeFile { id: string; recordId: string | null; name: string; mediaType: string; bytes: Buffer }

export class FakeCatalog {
  revision = 1;
  records = new Map<string, FakeRecord>();
  files = new Map<string, FakeFile>();
  /** Bump the revision before the next commit to simulate a concurrent workspace save. */
  conflictOnce = false;
  put(bytes: Buffer, recordId: string | null = null, name = "upload.zip") {
    const id = randomUUID();
    this.files.set(id, { id, recordId, name, mediaType: "application/zip", bytes });
    return id;
  }
  filesOf(recordId: string) { return [...this.files.values()].filter(file => file.recordId === recordId); }
  private record(record: FakeRecord) {
    return { ...record, hash: "h", updated_at: "2026-12-04T00:00:00.000Z" };
  }
  private file(file: FakeFile) {
    return { id: file.id, recordId: file.recordId, name: file.name, mediaType: file.mediaType, sha256: createHash("sha256").update(file.bytes).digest("hex"), bytes: file.bytes.length, updatedAt: "2026-12-04T00:00:00.000Z" };
  }
  handle(method: string, input: any): unknown {
    if (method === "catalog.read") {
      if (input.ids) return { revision: this.revision, primary: false, records: input.ids.map((id: string) => this.records.get(id)).filter(Boolean).map((r: FakeRecord) => this.record(r)), next: null };
      const all = [...this.records.values()].filter(record => record.kind === input.kind).sort((a, b) => a.id.localeCompare(b.id)).filter(record => !input.after || record.id > input.after);
      const page = all.slice(0, input.limit ?? 100);
      return { revision: this.revision, primary: false, records: page.map(r => this.record(r)), next: all.length > page.length ? page.at(-1)!.id : null };
    }
    if (method === "catalog.commit") {
      if (this.conflictOnce) { this.conflictOnce = false; this.revision++; }
      if (input.revision !== this.revision) return { conflict: true };
      for (const record of input.records ?? []) this.records.set(record.id, { id: record.id, kind: record.kind, title: record.title, data: record.data });
      for (const id of input.deletes ?? []) this.records.delete(id);
      this.revision++;
      return { revision: this.revision, saved: (input.records ?? []).length };
    }
    if (method === "catalog.file.read") {
      const file = this.files.get(input.id);
      if (!file) throw Object.assign(new Error("Plugin file not found."), { code: "catalog_failed" });
      if (file.bytes.length > input.maxBytes) throw Object.assign(new Error(`Plugin file exceeds the ${input.maxBytes} byte read limit.`), { code: "catalog_failed" });
      return { file: this.file(file), dataBase64: file.bytes.toString("base64") };
    }
    if (method === "catalog.file.write") {
      if (input.recordId && !this.records.has(input.recordId)) throw Object.assign(new Error("Record not found."), { code: "catalog_failed" });
      const id = this.put(Buffer.from(input.dataBase64, "base64"), input.recordId ?? null, input.name);
      const file = this.files.get(id)!;
      file.mediaType = input.mediaType ?? "application/octet-stream";
      return { id, sha256: this.file(file).sha256, bytes: file.bytes.length, file: this.file(file) };
    }
    throw new Error(`unexpected ${method}`);
  }
}

export function request(actionId: string, input: Record<string, unknown>, network = false): RunnerRequest {
  return {
    protocolVersion: "1", kind: "integration-action",
    plugin: { id: "brandkit", version: "0.2.0" }, action: { id: actionId }, run: { id: "run-1" }, input,
    grants: {
      capabilities: network ? ["network-egress"] : [], databases: [], catalog: { ticket: "cat-1" },
      ...(network ? { network: { ticket: "net-1", allowedHosts: ["api.github.com", "codeload.github.com"], maxRequests: 3 } } : {}),
    },
  } as RunnerRequest;
}

export type Fetch = (input: { url: string; headers: Record<string, string> }) => { status: number; body: Uint8Array | string };

/** Runs one action; returns the worker's result line, every host call and the bytes it wrote as output. */
export async function runAction(catalog: FakeCatalog, req: RunnerRequest, fetch?: Fetch) {
  const inbound: unknown[] = [req];
  const calls: any[] = [];
  const written: any[] = [];
  let outputBytes = 0;
  const transport: WorkerLineTransport = {
    async next() { return inbound.shift(); },
    write(value: any) {
      outputBytes += JSON.stringify(value).length;
      if (value.kind !== "host-call") { written.push(value); return; }
      calls.push(value);
      const respond = (answer: { ok: boolean; result?: unknown; error?: unknown }) => inbound.push({ protocolVersion: "1", kind: "host-response", requestId: value.requestId, nextTicket: `t-${calls.length}`, ...answer });
      try {
        if (value.method === "network.fetch") {
          if (!fetch) throw Object.assign(new Error("no network"), { code: "network_denied" });
          const answer = fetch({ url: value.input.url, headers: value.input.headers });
          respond({ ok: true, result: { status: answer.status, headers: {}, bodyBase64: Buffer.from(answer.body).toString("base64") } });
        } else respond({ ok: true, result: catalog.handle(value.method, value.input) });
      } catch (error) {
        respond({ ok: false, error: { code: (error as { code?: string }).code ?? "catalog_failed", message: (error as Error).message } });
      }
    },
  };
  await runWorker(brandkitAction, transport);
  return { result: written[0], calls, outputBytes };
}
