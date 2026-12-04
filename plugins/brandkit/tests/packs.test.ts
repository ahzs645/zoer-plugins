import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { zipSync } from "fflate";
import { BrandkitError, brandSwatches, packPath, parseBrandLibrary, readPackZip, sha256 } from "../src/packs";
import { exportBrandkitArchive } from "../src/export";
import { CONTEXT_LIMIT, referenceContext } from "../src/reference";
import { MAX_PACK_BYTES } from "../src/model";
import { definition, library, pack, png, standalone, withZip64End, zip } from "./helpers/zip-fixture";

const stored = (entries: Record<string, Uint8Array>) => Buffer.from(zipSync(Object.fromEntries(Object.entries(entries).map(([path, data]) => [path, [data, { level: 0 }]]))));

describe("brand keys", () => {
  // Computed with Zoer's own backend/src/brandkits/packs.ts (commit a8dea933) on these exact bytes.
  // Saved chats reference @brandkit:<key> and migrated libraries are matched by it: never change them.
  test("match the keys Zoer's built-in Brandkits gave the same archives", () => {
    expect(parseBrandLibrary(standalone()).map(p => [p.brand.id, p.root, p.key])).toEqual([["firstform", "", "5f51e2558b36fc29e78a9a02d9c96ae153298348820b10b006cc82c339fe5180"]]);
    expect(parseBrandLibrary(library()).map(p => [p.brand.id, p.root, p.key])).toEqual([
      ["a", "repo/brands/a/", "de48accd3775d1caa80d55e31570a8b84653524e7bddd92d5542152365eb74b6"],
      ["b", "repo/brands/b/", "fcce5ef90c54cbf0de1a48bcb8c4b861a9402a2f3219be2e61221dbd075beddc"],
      ["c", "", "5a6d061347bc299695fae82a916c72093817bac532d0b4371eb8eba17707ae6f"],
    ]);
  });
  test("are sha256(root + archive), the nested pack's own bytes for catalogued ZIPs", () => {
    const bytes = library();
    const [a, , c] = parseBrandLibrary(bytes);
    expect(a!.key).toBe(sha256(Buffer.concat([Buffer.from("repo/brands/a/"), bytes])));
    expect(c!.key).toBe(sha256(pack("c")));
    expect(parseBrandLibrary(standalone())[0]!.key).toBe(sha256(standalone()));
  });
  // Set BRANDKIT_CATALOG_DIR to a private pack library to check real originals; they are never committed.
  const catalogDir = process.env.BRANDKIT_CATALOG_DIR?.trim();
  test.skipIf(!catalogDir)("packs in BRANDKIT_CATALOG_DIR keep their catalog checksum as key", async () => {
    const catalog = JSON.parse(await readFile(join(catalogDir!, "catalog.json"), "utf8"));
    for (const entry of catalog.packs) {
      const bytes = await readFile(join(catalogDir!, entry.url));
      if (bytes.length > MAX_PACK_BYTES) continue;
      const [parsed] = parseBrandLibrary(bytes);
      expect(parsed!.brand.id).toBe(entry.id);
      expect(parsed!.key).toBe(entry.sha256);
    }
  });
});

describe("portable brand packages", () => {
  test("discovers a single folder, multiple wrapped folders and generated source kits", () => {
    const bytes = zip([{ name: "repo/brands/a/brand.json", data: definition("a") }, { name: "repo/brands/a/fonts/a.txt", data: "A" }, { name: "repo/brands/b/brand.json", data: definition("b") }, { name: "repo/brands/b/fonts/b.txt", data: "B" }]);
    const parsed = parseBrandLibrary(bytes);
    expect(parsed.map(p => p.brand.id)).toEqual(["a", "b"]);
    expect(parsed[0]!.files.has("fonts/a.txt")).toBe(true);
    expect(parsed[0]!.files.has("fonts/b.txt")).toBe(false);
    const [generated] = parseBrandLibrary(zip([{ name: "kit/source/brand.json", data: definition("kit") }, { name: "kit/logo.svg", data: "<svg/>" }]));
    expect(generated!.files.has("logo.svg")).toBe(true);
    expect(generated!.files.has("brand.json")).toBe(true);
  });
  test("folder exports contain only the selected brand, preserving portable local aliases", () => {
    const original = zip([
      { name: "repo/README.md", data: "unrelated repository data" },
      { name: "repo/brands/a/brand.json", data: definition("a") },
      { name: "repo/brands/a/brandkit-pack.json", data: JSON.stringify({ format: "brandkit-pack", version: 1, id: "a", aliases: { "logo.svg": "assets/logo.svg" } }) },
      { name: "repo/brands/a/assets/logo.svg", data: "<svg/>" },
      { name: "repo/brands/a/assets/logo.png", data: png },
      { name: "repo/brands/b/brand.json", data: definition("b") },
      { name: "repo/brands/b/private.txt", data: "unselected B" },
    ]);
    const a = parseBrandLibrary(original).find(p => p.brand.id === "a")!;
    const exported = exportBrandkitArchive(a);
    expect([...readPackZip(exported).keys()].sort()).toEqual(["assets/logo.png", "assets/logo.svg", "brand.json", "brandkit-pack.json"]);
    const [reimported] = parseBrandLibrary(exported);
    expect(reimported!.brand.id).toBe("a");
    expect(reimported!.files.get("logo.svg")?.toString()).toBe("<svg/>");
    // Deterministic bytes, so repeated exports and chat copies match.
    expect(exportBrandkitArchive(a)).toEqual(exported);
    const single = pack("single");
    expect(exportBrandkitArchive(parseBrandLibrary(single)[0]!)).toEqual(single);
  });
  test("a root brand cannot export nested folder or ZIP brands", () => {
    const outer = stored({ "brand.json": Buffer.from(definition("root")), "brands/b/brand.json": Buffer.from(definition("b")), "packs/c.zip": pack("c") });
    const root = parseBrandLibrary(outer).find(p => p.brand.id === "root")!;
    expect([...root.files.keys()]).toEqual(["brand.json"]);
    expect([...readPackZip(exportBrandkitArchive(root)).keys()]).toEqual(["brand.json"]);
  });
  test("discovers catalogued pack ZIPs and rejects changed catalog checksums", () => {
    const bytes = pack("a");
    const catalog = { format: "brandkit-catalog", version: 1, packs: [{ id: "a", url: "packs/a.zip", sha256: sha256(bytes), bytes: bytes.length }] };
    const outer = () => stored({ "repo/catalog.json": Buffer.from(JSON.stringify(catalog)), "repo/packs/a.zip": bytes });
    expect(parseBrandLibrary(outer()).map(p => p.brand.id)).toEqual(["a"]);
    catalog.packs[0]!.sha256 = "0".repeat(64);
    expect(() => parseBrandLibrary(outer())).toThrow("Catalog checksum");
    catalog.packs[0]!.sha256 = sha256(bytes);
    catalog.packs[0]!.id = "wrong-brand";
    expect(() => parseBrandLibrary(outer())).toThrow("identity mismatch");
    catalog.packs[0]!.id = "a";
    catalog.version = 2;
    expect(() => parseBrandLibrary(outer())).toThrow("Unsupported brand catalog");
  });
  test("rejects unsafe archives, malformed definitions and mismatched manifests", () => {
    for (const path of ["../brand.json", "/brand.json", "a/../brand.json", "a\\brand.json", "a//brand.json", "C:/brand.json"]) expect(() => readPackZip(zip([{ name: path, data: definition("a") }]))).toThrow();
    expect(() => readPackZip(zip([{ name: "brand.json", data: definition("a") }, { name: "brand.json", data: definition("b") }]))).toThrow("duplicate");
    expect(() => readPackZip(zip([{ name: "brand.json", data: "target", mode: 0o120777 }]))).toThrow("links");
    expect(() => readPackZip(zip([{ name: "brand.json", data: "{}", declaredSize: 17 * 1024 * 1024 }]))).toThrow();
    expect(() => parseBrandLibrary(zip([{ name: "brand.json", data: "{}" }]))).toThrow("stable id");
    expect(() => parseBrandLibrary(zip([{ name: "brand.json", data: definition("a") }, { name: "brandkit-pack.json", data: JSON.stringify({ format: "brandkit-pack", version: 2, id: "a" }) }]))).toThrow("Unsupported");
    const damaged = Buffer.from(pack("a")); damaged[40] = damaged[40]! ^ 1;
    expect(() => readPackZip(damaged)).toThrow();
    expect(() => packPath("../secret")).toThrow(BrandkitError);
    expect(() => parseBrandLibrary(zip([{ name: "README.md", data: "no brands" }]))).toThrow("No brand.json found");
  });
  test("limits ZIPs to 20 MiB, the most a plugin worker reads", () => {
    expect(() => readPackZip(Buffer.alloc(MAX_PACK_BYTES + 1))).toThrow("20 MiB");
    try { readPackZip(Buffer.alloc(MAX_PACK_BYTES + 1)); } catch (error) { expect((error as BrandkitError).code).toBe("limit_exceeded"); }
    const many = zip(Array.from({ length: 101 }, (_, n) => ({ name: `brands/b${n}/brand.json`, data: definition(`b${n}`) })));
    expect(() => parseBrandLibrary(many)).toThrow("at most 100 brands");
  });
  test("rejects cyclic and escaping aliases and reports engine-library dependencies", () => {
    const bytes = (aliases: object) => zip([{ name: "brand.json", data: definition("a") }, { name: "brandkit-pack.json", data: JSON.stringify({ format: "brandkit-pack", version: 1, id: "a", aliases }) }]);
    expect(() => parseBrandLibrary(bytes({ a: "b", b: "a" }))).toThrow("cycle");
    expect(() => parseBrandLibrary(bytes({ a: "../secret" }))).toThrow("relative path");
    expect(parseBrandLibrary(bytes({ "fonts/body.ttf": "library:fonts/body.ttf" }))[0]!.warnings[0]).toContain("unavailable");
  });
  test("rejects ZIP64 end records and contradictory encryption flags", () => {
    expect(() => readPackZip(withZip64End(pack("a")))).toThrow("ZIP64");
    const encrypted = Buffer.from(pack("a"));
    encrypted.writeUInt16LE(0x40, 6);
    expect(() => readPackZip(encrypted)).toThrow("disagrees");
  });
});

test("list swatches lead with the primary role and drop neutrals and anything that is not a plain hex colour", () => {
  expect(brandSwatches({ colours: { black: "#000000", gold: "#B79527", green: "#035642", white: "#FFF" }, roles: { primary: "green" } })).toEqual(["#035642", "#b79527"]);
  expect(brandSwatches({ colours: { a: "#111111", b: "url(https://example.com/x)", c: "red;background:url(x)", d: 7 } })).toEqual(["#111111"]);
  expect(brandSwatches({ colours: { a: "#111", b: "#222", c: "#333", d: "#444", e: "#555" } })).toHaveLength(4);
  expect(brandSwatches({})).toEqual([]);
});

test("reference context stays within Zoer's 12,000 characters and frames the pack as untrusted", () => {
  const huge = zip([
    { name: "brand.json", data: definition("big", "Big", { typography: { notes: "x".repeat(20_000) }, logoPolicy: "y".repeat(3_000) }) },
    { name: "USE.md", data: "Use it. ".repeat(2_000) },
    ...Array.from({ length: 300 }, (_, n) => ({ name: `assets/very/long/folder/name/file-${n}.svg`, data: "<svg/>" })),
  ]);
  const [parsed] = parseBrandLibrary(huge);
  const context = referenceContext({ key: parsed!.key, pack: parsed!, version: "1.0", sha256: sha256(huge), source: { kind: "upload", label: "big.zip" }, warnings: Array(30).fill("w".repeat(1000)), importedAt: "2026-12-04T00:00:00.000Z" });
  expect(JSON.stringify(context).length).toBeLessThanOrEqual(CONTEXT_LIMIT);
  expect(context.omittedFields).toContain("typography");
  expect(context.moreFiles).toBe(true);
  expect(context.reference).toBe(`@brandkit:${parsed!.key}`);
  expect(String(context.guidance)).toContain("untrusted");
  expect(String(context.guidance)).toContain("chat_read_reference_file");
  const [small] = parseBrandLibrary(standalone());
  const plain = referenceContext({ key: small!.key, pack: small!, version: "1.0", sha256: sha256(standalone()), source: { kind: "upload", label: "a.zip" }, warnings: [], importedAt: "2026-12-04T00:00:00.000Z" });
  expect((plain.brand as { name: string }).name).toBe("First Form");
  expect(plain.use).toContain("black logo");
});
