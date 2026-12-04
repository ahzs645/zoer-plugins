/**
 * Brand pack intake (ported from Zoer's backend/src/brandkits/packs.ts). The pinned upstream
 * contract in vendor/brandkit owns format validation; this module owns limits, library
 * discovery and the brand key. Keep `key` identical to the host: saved chats reference
 * `@brandkit:<key>` and migrated libraries are matched by it.
 */
import { createHash } from "node:crypto";
import { WorkerHostError } from "@zoer/plugin-sdk";
import { readPackFiles } from "../vendor/brandkit/archive-node.js";
import { BrandPackError, brandDefinitions, brandReferenceSummary, catalogEntriesForPath, inspectBrandFiles, packMemberPath, verifyCatalogEntry, type PackCatalog } from "../vendor/brandkit/host.js";
import { MAX_BRANDS, MAX_PACK_BYTES, MAX_PACK_MIB } from "./model";

const MAX_EXPANDED_BYTES = 128 * 1024 * 1024;
export const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

/** A refusal the user can act on. `limit_exceeded` marks size and count limits. */
export class BrandkitError extends WorkerHostError {
  constructor(message: string, code = "invalid_pack") { super(message, code); this.name = "BrandkitError"; }
}
export type Brand = Record<string, unknown> & { id: string; name: string };
export interface ParsedPack {
  key: string;
  brand: Brand;
  root: string;
  archive: Buffer;
  /** Original member paths, excluding aliases and other brands, for a scoped portable export. */
  archiveFiles: Set<string>;
  exportOriginal: boolean;
  files: Map<string, Buffer>;
  warnings: string[];
}

/** Upstream owns format validation; the plugin owns error codes and import policy. */
function contract<T>(read: () => T): T {
  try { return read(); }
  catch (error) {
    if (error instanceof BrandPackError) throw new BrandkitError(error.message, error.code === "limit_exceeded" ? "limit_exceeded" : "invalid_pack");
    throw error;
  }
}
const buffer = (bytes: Uint8Array): Buffer => Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
export const packPath = (value: unknown): string => contract(() => packMemberPath(value));
export const brandVersion = (brand: Brand) => String(brand.displayVersion ?? brand.version ?? "unversioned").slice(0, 100);

/** Bounded, inert intake from the pinned upstream contract; never extracts to disk. */
export function readPackZip(archive: Uint8Array): Map<string, Buffer> {
  if (!archive.length || archive.length > MAX_PACK_BYTES) throw new BrandkitError(`ZIP files must be at most ${MAX_PACK_MIB} MiB.`, "limit_exceeded");
  return contract(() => new Map([...readPackFiles(archive)].map(([path, bytes]) => [path, buffer(bytes)])));
}
function parseFolder(archive: Buffer, all: Map<string, Buffer>, definitionPath: string): ParsedPack {
  const inspected = contract(() => inspectBrandFiles(all, { definitionPath }));
  return { key: sha256(Buffer.concat([Buffer.from(inspected.root), archive])), brand: inspected.brand as Brand,
    root: inspected.root, archive, archiveFiles: inspected.archiveFiles, exportOriginal: inspected.exportOriginal,
    files: new Map([...inspected.files].map(([path, bytes]) => [path, buffer(bytes)])), warnings: inspected.warnings };
}
function catalogObject(bytes: Buffer): PackCatalog | undefined {
  try {
    const value = JSON.parse(bytes.toString("utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) return value.format === "brandkit-catalog" ? value : undefined;
  } catch { /* Return a bounded, useful error below. */ }
  throw new BrandkitError("catalog.json must contain a JSON object.");
}

/** Single pack, wrapped folder, or a repository containing several folders / catalogued ZIPs. */
export function parseBrandLibrary(input: Uint8Array): ParsedPack[] {
  const archive = buffer(input);
  const files = readPackZip(archive);
  const definitions = brandDefinitions(files);
  if (definitions.length > MAX_BRANDS) throw new BrandkitError(`Import at most ${MAX_BRANDS} brands at a time.`, "limit_exceeded");
  const packs = definitions.map(path => parseFolder(archive, files, path));
  // Library discovery and one nesting level are import policy, separate from pack interpretation.
  const nested = [...files].filter(([path]) => /\.zip$/i.test(path));
  if (nested.length > MAX_BRANDS) throw new BrandkitError(`Import at most ${MAX_BRANDS} pack ZIPs at a time.`, "limit_exceeded");
  let expanded = 0;
  for (const [path, bytes] of nested) {
    const members = readPackZip(bytes);
    expanded += [...members.values()].reduce((n, value) => n + value.length, 0);
    if (expanded > MAX_EXPANDED_BYTES) throw new BrandkitError("Nested packs exceed the library size limit.", "limit_exceeded");
    const roots = brandDefinitions(members);
    if (!roots.length) continue;
    const nestedPacks = roots.map(root => parseFolder(bytes, members, root));
    // A parent brand must never expose another brand's nested package as an asset.
    for (const parent of packs) if (parent.archive === archive) {
      const assetRoot = parent.root.endsWith("source/") ? parent.root.slice(0, -7) : parent.root;
      if (path.startsWith(assetRoot)) {
        const relative = path.slice(assetRoot.length);
        parent.files.delete(relative); parent.archiveFiles.delete(relative); parent.exportOriginal = false;
      }
    }
    // Catalog metadata never executes code or fetches URLs. Verify exact local bytes and identity.
    for (const [catalogPath, catalogBytes] of files) if (/(^|\/)catalog\.json$/.test(catalogPath)) {
      const catalog = catalogObject(catalogBytes);
      if (!catalog) continue;
      contract(() => {
        for (const entry of catalogEntriesForPath(catalog, catalogPath, path)) {
          verifyCatalogEntry(entry, { sha256: sha256(bytes), bytes: bytes.length,
            id: nestedPacks.find(pack => pack.brand.id === entry.id)?.brand.id ?? "" });
        }
      });
    }
    packs.push(...nestedPacks);
    if (packs.length > MAX_BRANDS) throw new BrandkitError(`Import at most ${MAX_BRANDS} brands at a time.`, "limit_exceeded");
  }
  if (!packs.length) throw new BrandkitError("No brand.json found. Use a brand pack ZIP or a repository with brands/<id>/brand.json or packs/<id>.zip.");
  return [...new Map(packs.map(pack => [pack.key, pack])).values()];
}

export const brandSummary = (brand: Brand) => brandReferenceSummary(brand);

/**
 * Up to four colours for a list preview: the brand's primary role first, then its palette
 * without black and white. Pack data is untrusted, so only plain hex values pass.
 */
export function brandSwatches(brand: Record<string, unknown>) {
  const colours = brand.colours && typeof brand.colours === "object" ? brand.colours as Record<string, unknown> : {};
  const primary = (brand.roles as Record<string, unknown> | undefined)?.primary;
  const ordered = [typeof primary === "string" ? colours[primary] : undefined, ...Object.values(colours)];
  const hex = ordered.filter((value): value is string => typeof value === "string" && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)).map(value => value.toLowerCase());
  return [...new Set(hex)].filter(value => !["#000", "#000000", "#fff", "#ffffff"].includes(value)).slice(0, 4);
}
