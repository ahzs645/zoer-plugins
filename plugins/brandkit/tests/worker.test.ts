import { describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { parseBrandLibrary, readPackZip, sha256 } from "../src/packs";
import { BRAND_KIND, IMPORTING_KIND, PENDING_KIND, type BrandRecordData, type ImportResult } from "../src/model";
import { FakeCatalog, request, runAction } from "./helpers/fake-host";
import { definition, library, pack, png, standalone, zip } from "./helpers/zip-fixture";

const source = { kind: "upload", label: "library.zip" };
const keysOf = (bytes: Buffer) => Object.fromEntries(parseBrandLibrary(bytes).map(p => [p.brand.id, p.key]));
const brandData = (catalog: FakeCatalog, key: string) => catalog.records.get(key)!.data as unknown as BrandRecordData;

describe("brands.preview", () => {
  test("lists the brands of an unattached ZIP with keys, versions and swatches", async () => {
    const catalog = new FakeCatalog();
    const fileId = catalog.put(library());
    const { result } = await runAction(catalog, request("brands.preview", { fileId }));
    expect(result.ok).toBe(true);
    expect(result.output.sha256).toBe(sha256(library()));
    expect(result.output.brands.map((b: { id: string }) => b.id)).toEqual(["a", "b", "c"]);
    expect(result.output.brands[0]).toEqual({ key: keysOf(library()).a, id: "a", name: "a", version: "1.0", fileCount: 1, warnings: [], colors: ["#112233"] });
    expect(catalog.records.size).toBe(0);
  });
  test("refuses files of loaded brands, missing files and ZIPs over 20 MiB", async () => {
    const catalog = new FakeCatalog();
    catalog.records.set("r", { id: "r", kind: BRAND_KIND, title: "R", data: {} });
    expect((await runAction(catalog, request("brands.preview", { fileId: catalog.put(pack("a"), "r") }))).result.error.message).toContain("not a file of a loaded brand");
    expect((await runAction(catalog, request("brands.preview", { fileId: "missing" }))).result.error.code).toBe("not_found");
    const big = (await runAction(catalog, request("brands.preview", { fileId: catalog.put(Buffer.alloc(20 * 1024 * 1024 + 1)) }))).result.error;
    expect(big).toMatchObject({ code: "limit_exceeded" });
    expect(big.message).toContain("20 MiB");
    expect((await runAction(catalog, request("brands.preview", { fileId: "../x" }))).result.error.code).toBe("invalid_input");
  });
});

describe("brands.import from an upload", () => {
  test("stores each brand as a record with its files, a scoped ZIP and a chat reference", async () => {
    const catalog = new FakeCatalog();
    const bytes = library();
    const fileId = catalog.put(bytes);
    const keys = keysOf(bytes);
    const { result } = await runAction(catalog, request("brands.import", { fileId, keys: [keys.a, keys.c], source }));
    expect(result.ok).toBe(true);
    const output = result.output as ImportResult;
    expect(output).toMatchObject({ remaining: [], failed: [], consumedFileIds: [] });
    expect(output.imported.map(entry => entry.name)).toEqual(["a", "c"]);
    const record = catalog.records.get(keys.a!)!;
    expect(record).toMatchObject({ kind: BRAND_KIND, title: "a" });
    const data = record.data as unknown as BrandRecordData;
    expect(data).toMatchObject({ key: keys.a, id: "a", name: "a", version: "1.0", root: "repo/brands/a/", sha256: sha256(bytes), fileCount: 1, warnings: [], source, colors: ["#112233"] });
    expect(data.reference!.description).toBe("1.0 · library.zip");
    expect(data.reference!.files.map(file => file.path)).toEqual(["brand.json"]);
    expect(data.reference!.archive.name).toBe("a.zip");
    expect((data.reference!.context as { reference: string }).reference).toBe(`@brandkit:${keys.a}`);
    // Every referenced file is attached to the record; the folder brand's ZIP holds only its own files.
    const attached = catalog.filesOf(keys.a!);
    expect(new Set(attached.map(file => file.id))).toEqual(new Set([...data.reference!.files.map(file => file.fileId), data.reference!.archive.fileId]));
    expect([...readPackZip(catalog.files.get(data.reference!.archive.fileId)!.bytes).keys()]).toEqual(["brand.json"]);
    // A catalogued nested pack is standalone: its ZIP is the original bytes.
    const c = brandData(catalog, keys.c!);
    expect(catalog.files.get(c.reference!.archive.fileId)!.bytes).toEqual(pack("c"));
    expect(c.sha256).toBe(sha256(pack("c")));
    // The upload itself stays unattached for the workspace to delete.
    expect(catalog.files.get(fileId)!.recordId).toBeNull();
  });

  test("stores identical files once and resolves alias paths to the same file", async () => {
    const catalog = new FakeCatalog();
    const bytes = zip([{ name: "brand.json", data: definition("dup") }, { name: "reference/logo.png", data: png }, { name: "site/logo.png", data: png }]);
    const key = keysOf(bytes).dup!;
    await runAction(catalog, request("brands.import", { fileId: catalog.put(bytes), keys: [key], source }));
    const files = brandData(catalog, key).reference!.files;
    expect(files.find(file => file.path === "reference/logo.png")!.fileId).toBe(files.find(file => file.path === "site/logo.png")!.fileId);
    expect(catalog.filesOf(key)).toHaveLength(3);
    // Standalone packs keep their original bytes.
    expect(catalog.files.get(brandData(catalog, key).reference!.archive.fileId)!.bytes).toEqual(bytes);
  });

  test("re-importing a loaded version writes no files and updates its source", async () => {
    const catalog = new FakeCatalog();
    const bytes = standalone();
    const key = keysOf(bytes).firstform!;
    await runAction(catalog, request("brands.import", { fileId: catalog.put(bytes), keys: [key], source }));
    const before = catalog.files.size;
    const reference = brandData(catalog, key).reference;
    const { result } = await runAction(catalog, request("brands.import", { fileId: catalog.put(bytes), keys: [key], source: { kind: "bundled", label: "Supplied brand packs" } }));
    expect(result.output.imported).toEqual([{ key, name: "First Form", fileCount: 3, skippedFiles: 0 }]);
    expect(catalog.files.size).toBe(before + 1);
    expect(brandData(catalog, key).reference).toEqual(reference!);
    expect(brandData(catalog, key).source).toEqual({ kind: "bundled", label: "Supplied brand packs" });
  });

  test("a new version of the same brand gets its own key and both stay loaded", async () => {
    const catalog = new FakeCatalog();
    const v1 = standalone(), v2 = zip([{ name: "brand.json", data: definition("firstform", "First Form", { version: "2.0" }) }]);
    await runAction(catalog, request("brands.import", { fileId: catalog.put(v1), keys: [keysOf(v1).firstform], source }));
    await runAction(catalog, request("brands.import", { fileId: catalog.put(v2), keys: [keysOf(v2).firstform], source }));
    expect([...catalog.records.values()].filter(record => record.kind === BRAND_KIND).map(record => (record.data as unknown as BrandRecordData).version).sort()).toEqual(["1.0", "2.0"]);
  });

  test("retries a commit after a concurrent save", async () => {
    const catalog = new FakeCatalog();
    catalog.conflictOnce = true;
    const bytes = pack("a");
    const { result } = await runAction(catalog, request("brands.import", { fileId: catalog.put(bytes), keys: [keysOf(bytes).a], source }));
    expect(result.ok).toBe(true);
    expect(catalog.records.get(keysOf(bytes).a!)!.kind).toBe(BRAND_KIND);
  });

  test("refuses keys outside the preview, and a library beyond 100 brands", async () => {
    const catalog = new FakeCatalog();
    const fileId = catalog.put(pack("a"));
    expect((await runAction(catalog, request("brands.import", { fileId, keys: ["0".repeat(64)], source }))).result.error.code).toBe("invalid_input");
    expect((await runAction(catalog, request("brands.import", { fileId, keys: ["not-a-key"], source }))).result.error.code).toBe("invalid_input");
    for (let n = 0; n < 100; n++) catalog.records.set(n.toString(16).padStart(64, "0"), { id: n.toString(16).padStart(64, "0"), kind: n % 2 ? BRAND_KIND : PENDING_KIND, title: `B${n}`, data: {} });
    const refused = (await runAction(catalog, request("brands.import", { fileId, keys: [keysOf(pack("a")).a], source }))).result.error;
    expect(refused).toMatchObject({ code: "limit_exceeded" });
    expect(refused.message).toContain("at most 100 loaded brands");
  });
});

/** Text over a 4-letter alphabet: compresses about 4:1, so large brands fit a 20 MiB ZIP. */
function lowEntropy(size: number, seed: number) {
  const bytes = Buffer.alloc(size);
  let state = seed;
  for (let n = 0; n < size; n++) { state = (state * 1103515245 + 12345) >>> 0; bytes[n] = 97 + (state >>> 30); }
  return bytes;
}

describe("write budget", () => {
  test("one run writes at most 40 MiB and leaves the rest for the next run", async () => {
    const MiB = 1024 * 1024;
    const entries: Record<string, [Uint8Array, { level: 6 }]> = {};
    for (const id of ["x", "y", "z"]) {
      entries[`brands/${id}/brand.json`] = [Buffer.from(definition(id)), { level: 6 }];
      entries[`brands/${id}/data.txt`] = [lowEntropy(15 * MiB, id.charCodeAt(0)), { level: 6 }];
    }
    const bytes = Buffer.from(zipSync(entries));
    expect(bytes.length).toBeLessThan(20 * MiB);
    const catalog = new FakeCatalog();
    const fileId = catalog.put(bytes);
    const keys = keysOf(bytes);
    const first = await runAction(catalog, request("brands.import", { fileId, keys: [keys.x, keys.y, keys.z], source }));
    expect(first.result.output.imported.map((entry: { name: string }) => entry.name)).toEqual(["x", "y"]);
    expect(first.result.output.remaining).toEqual([keys.z]);
    // What the worker wrote fits Zoer's 64 MiB output budget.
    expect(first.outputBytes).toBeLessThan(64 * MiB);
    const second = await runAction(catalog, request("brands.import", { fileId, keys: first.result.output.remaining, source }));
    expect(second.result.output).toMatchObject({ remaining: [] });
    expect(catalog.records.get(keys.z!)!.kind).toBe(BRAND_KIND);
  }, 60_000);

  test("a brand that needs more than 40 MiB is refused before anything is written", async () => {
    const MiB = 1024 * 1024;
    const bytes = Buffer.from(zipSync({ "brand.json": [Buffer.from(definition("huge")), { level: 6 }], "a.txt": [lowEntropy(15 * MiB, 1), { level: 6 }], "b.txt": [lowEntropy(15 * MiB, 2), { level: 6 }], "c.txt": [lowEntropy(12 * MiB, 3), { level: 6 }] }));
    const catalog = new FakeCatalog();
    const fileId = catalog.put(bytes);
    const { result } = await runAction(catalog, request("brands.import", { fileId, keys: [keysOf(bytes).huge], source }));
    expect(result.error.code).toBe("limit_exceeded");
    expect(result.error.message).toContain("at most 40 MiB per brand");
    expect(catalog.records.size).toBe(0);
    expect(catalog.files.size).toBe(1);
  }, 60_000);
});

describe("brands.import of migrated brands", () => {
  function migrated() {
    const catalog = new FakeCatalog();
    const bytes = library();
    const keys = keysOf(bytes);
    // Zoer's migration: one pending record and one unattached original per brand, even for a shared ZIP.
    for (const id of ["a", "b"]) {
      const fileId = catalog.put(bytes, null, `${id}.zip`);
      catalog.records.set(keys[id]!, { id: keys[id]!, kind: PENDING_KIND, title: id, data: { fileId, root: `repo/brands/${id}/`, source: { kind: "github", label: "team/brands", repository: "https://github.com/team/brands", ref: "main", commit: "a".repeat(40) }, importedAt: "2026-01-02T03:04:05.000Z", name: id, id, version: "1.0" } });
    }
    return { catalog, keys };
  }

  test("overwrites each pending record with the brand record of the same key and reports the originals to delete", async () => {
    const { catalog, keys } = migrated();
    const originals = [keys.a, keys.b].map(key => (catalog.records.get(key!)!.data as { fileId: string }).fileId);
    const { result, calls } = await runAction(catalog, request("brands.import", { keys: [keys.a, keys.b] }));
    expect(result.ok).toBe(true);
    expect(result.output.failed).toEqual([]);
    expect(result.output.consumedFileIds.sort()).toEqual([...originals].sort());
    // Upserts only: a commit never deletes the pending ID it saves.
    expect(calls.filter(call => call.method === "catalog.commit").every(call => !call.input.deletes)).toBe(true);
    for (const key of [keys.a!, keys.b!]) {
      const record = catalog.records.get(key)!;
      expect(record.kind).toBe(BRAND_KIND);
      const data = record.data as unknown as BrandRecordData;
      expect(data.importedAt).toBe("2026-01-02T03:04:05.000Z");
      expect(data.source).toMatchObject({ kind: "github", commit: "a".repeat(40) });
      expect(data.pending).toBeUndefined();
      expect(data.reference!.description).toBe("1.0 · team/brands");
    }
  });

  test("a failed brand keeps its pending record and its original", async () => {
    const { catalog, keys } = migrated();
    const originalA = (catalog.records.get(keys.a!)!.data as { fileId: string }).fileId;
    const pendingB = catalog.records.get(keys.b!)!;
    (pendingB.data as { root: string }).root = "elsewhere/";
    const { result } = await runAction(catalog, request("brands.import", { keys: [keys.a, keys.b, "f".repeat(64)] }));
    expect(result.output.imported.map((entry: { key: string }) => entry.key)).toEqual([keys.a]);
    expect(result.output.failed.map((entry: { key: string }) => entry.key)).toEqual([keys.b, "f".repeat(64)]);
    expect(result.output.consumedFileIds).toEqual([originalA]);
    expect(catalog.records.get(keys.b!)!.kind).toBe(PENDING_KIND);
  });

  test("an interrupted move is retried from the pending data it kept", async () => {
    const { catalog, keys } = migrated();
    const record = catalog.records.get(keys.a!)!;
    catalog.records.set(keys.a!, { ...record, kind: IMPORTING_KIND, data: { name: "a", pending: record.data } });
    const { result } = await runAction(catalog, request("brands.import", { keys: [keys.a] }));
    expect(result.output.imported).toHaveLength(1);
    expect(result.output.consumedFileIds).toEqual([(record.data as { fileId: string }).fileId]);
    expect(catalog.records.get(keys.a!)!.kind).toBe(BRAND_KIND);
  });
});

describe("brands.fetch-github", () => {
  const commit = "b".repeat(40);
  test("resolves the default branch to a fixed commit, downloads it and stores a parsed snapshot", async () => {
    const catalog = new FakeCatalog();
    const urls: string[] = [];
    const { result, calls } = await runAction(catalog, request("brands.fetch-github", { repository: "https://github.com/team/brands" }, true), ({ url, headers }) => {
      urls.push(url);
      expect(headers["user-agent"]).toBe("Zoer-Brandkit");
      if (url === "https://api.github.com/repos/team/brands") return { status: 200, body: JSON.stringify({ default_branch: "main" }) };
      if (url === "https://api.github.com/repos/team/brands/commits/main") return { status: 200, body: JSON.stringify({ sha: commit }) };
      if (url === `https://codeload.github.com/team/brands/zip/${commit}`) return { status: 200, body: library() };
      return { status: 404, body: "" };
    });
    expect(urls).toHaveLength(3);
    expect(calls.filter(call => call.method === "network.fetch").every(call => !call.input.auth)).toBe(true);
    expect(result.output.source).toEqual({ kind: "github", label: "team/brands", repository: "https://github.com/team/brands", ref: "main", commit });
    const file = catalog.files.get(result.output.fileId)!;
    expect(file).toMatchObject({ recordId: null, name: `team-brands-${commit.slice(0, 12)}.zip` });
    expect(file.bytes).toEqual(library());
    expect(result.output.preview.brands).toHaveLength(3);
  });
  test("uses a requested ref and explains missing or private repositories", async () => {
    const catalog = new FakeCatalog();
    const urls: string[] = [];
    const { result } = await runAction(catalog, request("brands.fetch-github", { repository: "team/brands", ref: "v2" }, true), ({ url }) => {
      urls.push(url);
      return url.endsWith("/brands") ? { status: 200, body: JSON.stringify({ default_branch: "main" }) } : { status: 404, body: "{}" };
    });
    expect(urls[1]).toBe("https://api.github.com/repos/team/brands/commits/v2");
    expect(result.error.message).toContain("public repositories");
    expect(catalog.files.size).toBe(0);
  });
  test("rejects bad repositories before any request, and stores nothing that does not parse", async () => {
    const catalog = new FakeCatalog();
    const refused = await runAction(catalog, request("brands.fetch-github", { repository: "https://token@github.com/team/brands" }, true), () => { throw new Error("unexpected"); });
    expect(refused.calls).toHaveLength(0);
    expect(refused.result.error.message).toContain("without credentials");
    const unusable = await runAction(catalog, request("brands.fetch-github", { repository: "team/brands" }, true), ({ url }) =>
      url.includes("codeload") ? { status: 200, body: zip([{ name: "README.md", data: "no brands" }]) } : { status: 200, body: JSON.stringify({ default_branch: "main", sha: commit }) });
    expect(unusable.result.error.message).toContain("No brand.json");
    expect(catalog.files.size).toBe(0);
  });
  test("reports snapshots over 20 MiB", async () => {
    const catalog = new FakeCatalog();
    const { result } = await runAction(catalog, request("brands.fetch-github", { repository: "team/brands" }, true), ({ url }) => {
      if (url.includes("codeload")) throw Object.assign(new Error("Network response exceeded its size limit."), { code: "network_failed" });
      return { status: 200, body: JSON.stringify({ default_branch: "main", sha: commit }) };
    });
    expect(result.error).toMatchObject({ code: "limit_exceeded" });
    expect(result.error.message).toContain("20 MiB");
  });
});
