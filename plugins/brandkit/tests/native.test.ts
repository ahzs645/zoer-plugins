import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createBridge, type NativeHost } from "../src/native/bridge";
import { importAll } from "../src/native/flows";
import { ImportSession } from "../src/native/import-session";
import { readSuppliedPack, suppliedPacks } from "../src/native/supplied";
import { pack } from "./helpers/zip-fixture";

function fakeHost(answer: (method: string, input: any) => unknown) {
  const calls: Array<{ method: string; input: any }> = [];
  const host: NativeHost = { async request(method, input) { calls.push({ method, input }); return answer(method, input); }, subscribe: () => () => {} };
  return { host, calls };
}

describe("bridge", () => {
  test("runs actions and polls the run Zoer answers with { run }", async () => {
    let polls = 0;
    const { host, calls } = fakeHost((method) => {
      if (method === "action") return { run: { id: "run-1" } };
      if (method === "run") return { run: { status: ++polls < 2 ? "running" : "succeeded", output: { brands: [] } } };
    });
    const bridge = createBridge(host, { pollMs: 1 });
    expect(await bridge.preview("file-1")).toEqual({ brands: [] } as never);
    expect(calls[0]).toEqual({ method: "action", input: { actionId: "brands.preview", input: { fileId: "file-1" } } });
  });
  test("reports a failed run's error", async () => {
    const { host } = fakeHost((method) => method === "action" ? { run: { id: "r" } } : { run: { status: "failed", error: "ZIP files must be at most 20 MiB." } });
    await expect(createBridge(host, { pollMs: 1 }).fetchGithub("team/brands")).rejects.toThrow("20 MiB");
  });
  test("removing a brand lists its files, deletes the record, then each file", async () => {
    const { host, calls } = fakeHost((method) => {
      if (method === "catalog.files.list") return { files: [{ id: "f1" }, { id: "f2" }], next: null };
      if (method === "catalog.list") return { revision: 7, records: [], next: null };
      if (method === "catalog.commit") return { revision: 8, saved: 0, deleted: 1 };
      return { deleted: true };
    });
    await createBridge(host).removeBrand("k");
    expect(calls.map(call => call.method)).toEqual(["catalog.files.list", "catalog.list", "catalog.commit", "catalog.files.delete", "catalog.files.delete"]);
    expect(calls[2]!.input).toEqual({ revision: 7, deletes: ["k"] });
  });
});

describe("importAll", () => {
  test("continues with remaining keys, deletes consumed originals after each run and prunes stale files", async () => {
    const runs: string[][] = [];
    const deleted: string[] = [];
    const pruned: Array<[string, string[]]> = [];
    const bridge = {
      async importRun(input: { keys: string[] }) {
        runs.push(input.keys);
        return runs.length === 1
          ? { imported: [{ key: "a", name: "A", fileCount: 1, skippedFiles: 0 }], remaining: ["b"], failed: [], consumedFileIds: ["orig-a"] }
          : { imported: [{ key: "b", name: "B", fileCount: 1, skippedFiles: 0 }], remaining: [], failed: [], consumedFileIds: ["orig-b"] };
      },
      async deleteFile(id: string) { deleted.push(id); },
      async library() { return { revision: 1, importing: [], pending: [], brands: ["a", "b"].map(id => ({ id, kind: "brand", title: id, hash: "", updated_at: "", data: { reference: { files: [{ path: "brand.json", fileId: `${id}-1` }], archive: { fileId: `${id}-zip`, name: `${id}.zip` } } } })) }; },
      async pruneFiles(key: string, keep: Set<string>) { pruned.push([key, [...keep]]); },
    };
    const progress: string[] = [];
    const outcome = await importAll(bridge as never, { keys: ["a", "b"] }, p => progress.push(`${p.done}/${p.total}`));
    expect(runs).toEqual([["a", "b"], ["b"]]);
    expect(deleted).toEqual(["orig-a", "orig-b"]);
    expect(pruned).toEqual([["a", ["a-1", "a-zip"]], ["b", ["b-1", "b-zip"]]]);
    expect(progress).toEqual(["0/2", "1/2", "2/2"]);
    expect(outcome.imported).toHaveLength(2);
  });
  test("stops when a run makes no progress", async () => {
    const bridge = { importRun: async () => ({ imported: [], remaining: ["a"], failed: [], consumedFileIds: [] }), deleteFile: async () => {}, library: async () => ({ brands: [] }), pruneFiles: async () => {} };
    await expect(importAll(bridge as never, { keys: ["a"] })).rejects.toThrow("could not make progress");
  });
});

describe("import session", () => {
  test("deletes replaced, abandoned and late drafts, and the draft of a finished import", async () => {
    const discarded: string[] = [];
    const session = new ImportSession(async id => { discarded.push(id); });
    const first = await session.begin();
    expect(await session.accept(first, "f1")).toBe(true);
    const second = await session.begin();
    expect(discarded).toEqual(["f1"]);
    expect(await session.accept(first, "late")).toBe(false);
    expect(discarded).toEqual(["f1", "late"]);
    expect(await session.accept(second, "f2")).toBe(true);
    await session.close();
    expect(discarded).toEqual(["f1", "late", "f2"]);
    const third = await session.begin();
    await session.accept(third, "f3");
    await session.finish();
    expect(discarded.at(-1)).toBe("f3");
    expect(session.draft).toBeNull();
  });
});

describe("supplied packs", () => {
  const bytes = pack("supplied");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const assets = (catalog: unknown, zipBytes = bytes) => ({
    async listAssets() { return { assets: [{ path: "catalog.json", bytes: 10 }, { path: "packs/supplied.zip", bytes: zipBytes.length }, { path: "packs/unlisted.zip", bytes: 5 }], truncated: false }; },
    async readAsset(path: string) { return new Blob([path === "catalog.json" ? JSON.stringify(catalog) : zipBytes]); },
  });
  const catalog = { format: "brandkit-catalog", version: 1, name: "Test packs", packs: [
    { id: "supplied", name: "Supplied", url: "packs/supplied.zip", sha256: digest, bytes: bytes.length, brandVersion: "1.0" },
    { id: "remote", name: "Remote", url: "https://example.com/remote.zip", sha256: digest, bytes: 1 },
    { id: "nochecksum", name: "No checksum", url: "packs/unlisted.zip" },
  ] };
  test("offers only catalogued local packs with a checksum and size", async () => {
    const packs = await suppliedPacks(assets(catalog));
    expect(packs.map(entry => [entry.id, entry.path, entry.brandVersion])).toEqual([["supplied", "packs/supplied.zip", "1.0"]]);
  });
  test("shows nothing without assets or on a Zoer without the assets bridge", async () => {
    expect(await suppliedPacks({ listAssets: async () => ({ assets: [], truncated: false }), readAsset: async () => new Blob() })).toEqual([]);
    expect(await suppliedPacks({ listAssets: async () => { throw new Error("Unknown bridge method"); }, readAsset: async () => new Blob() })).toEqual([]);
  });
  test("rejects an invalid catalog", async () => {
    await expect(suppliedPacks(assets({ format: "other", packs: [] }))).rejects.toThrow("brandkit-catalog v1");
  });
  test("verifies SHA-256 and size before handing the ZIP on", async () => {
    const [entry] = await suppliedPacks(assets(catalog));
    const file = await readSuppliedPack(assets(catalog), entry!);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
    expect(file.name).toBe("supplied.zip");
    await expect(readSuppliedPack(assets(catalog, pack("changed")), entry!)).rejects.toThrow("catalog checksum");
    await expect(readSuppliedPack(assets(catalog), { ...entry!, bytes: 21 * 1024 * 1024 })).rejects.toThrow("20 MiB");
  });
});
