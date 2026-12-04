/**
 * The isolated worker actions (worker/brandkit.js):
 *
 * - `brands.preview` (read): parse an unattached catalog file holding a ZIP and list its brands.
 * - `brands.fetch-github` (local_write): snapshot a public GitHub repository at a fixed commit
 *   into an unattached catalog file, after checking that it parses.
 * - `brands.import` (local_write): store the selected brands as `brand` records of this person's
 *   catalog, with their files and portable ZIP attached, and the `data.reference` block Zoer
 *   offers to chats as `@brandkit:<key>`. Also finishes brands Zoer's migration left as
 *   `brand-pending` records.
 *
 * Importing a pending brand overwrites its `brand-pending` record by saving the `brand` record
 * with the same ID (record IDs are unique across kinds, and a commit cannot save and delete one
 * ID). Workers cannot delete or list catalog files, so the workspace deletes the originals an
 * import consumed (`consumedFileIds`, reported only after the final commit) and prunes files a
 * record no longer references.
 */
import { WorkerHostError, type WorkerContext } from "@zoer/plugin-sdk";
import type { PluginCatalogRecord, PluginCatalogRecordInput } from "@zoer/api-types";
import { exportBrandkitArchive } from "./export";
import { downloadGithubLibrary } from "./github";
import { BrandkitError, brandSwatches, brandVersion, parseBrandLibrary, sha256, type ParsedPack } from "./packs";
import { referenceContext, referenceDescription } from "./reference";
import {
  BRAND_KIND, IMPORTING_KIND, MAX_BRANDS, MAX_BRAND_STORED_BYTES, MAX_BRAND_STORED_MIB, MAX_PACK_BYTES, MAX_PACK_MIB, MAX_REFERENCE_FILES, PENDING_KIND, formatMiB,
  type BrandRecordData, type BrandSource, type FetchGithubResult, type ImportResult, type PendingBrandData, type PreviewResult,
} from "./model";

const FILE_ID = /^[A-Za-z0-9_-]{1,200}$/;
const KEY = /^[a-f0-9]{64}$/;
/** Room left for `data.reference.files` in a record's data (Zoer allows 300,000 serialized characters). */
const REFERENCE_FILES_CHARS = 240_000;

type Catalog = WorkerContext["catalog"];

function fileIdOf(value: unknown): string {
  if (typeof value !== "string" || !FILE_ID.test(value)) throw new BrandkitError("Choose an uploaded ZIP first.", "invalid_input");
  return value;
}

/** Bytes of an unattached catalog file (an upload, a GitHub snapshot or a migrated original). */
async function readOriginal(catalog: Catalog, fileId: string): Promise<Buffer> {
  let result;
  try { result = await catalog.readFile(fileId, MAX_PACK_BYTES); }
  catch (error) {
    if (error instanceof WorkerHostError && /limit|exceeds/i.test(error.message)) throw new BrandkitError(`ZIP files must be at most ${MAX_PACK_MIB} MiB, the most a plugin worker can read. Upload a smaller ZIP of the brands you need.`, "limit_exceeded");
    if (error instanceof WorkerHostError && /not found/i.test(error.message)) throw new BrandkitError("The uploaded ZIP is no longer available. Add it again.", "not_found");
    throw error;
  }
  if (result.file.recordId) throw new BrandkitError("Choose an uploaded ZIP, not a file of a loaded brand.", "invalid_input");
  return Buffer.from(result.dataBase64, "base64");
}

function previewOf(archive: Buffer, packs: ParsedPack[]): PreviewResult {
  return {
    sha256: sha256(archive), bytes: archive.length,
    brands: packs.map(pack => ({ key: pack.key, id: pack.brand.id, name: pack.brand.name, version: brandVersion(pack.brand), fileCount: pack.files.size, warnings: pack.warnings, colors: brandSwatches(pack.brand) })),
  };
}

async function previewAction(context: WorkerContext): Promise<PreviewResult> {
  const input = (context.request.input ?? {}) as { fileId?: unknown };
  const archive = await readOriginal(context.catalog, fileIdOf(input.fileId));
  return previewOf(archive, parseBrandLibrary(archive));
}

async function fetchGithubAction(context: WorkerContext): Promise<FetchGithubResult> {
  const input = (context.request.input ?? {}) as { repository?: unknown; ref?: unknown };
  const { archive, source } = await downloadGithubLibrary(input => context.network.fetch(input), input.repository, input.ref);
  const bytes = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  // Parse before storing, so an unusable repository leaves no file behind.
  const preview = previewOf(bytes, parseBrandLibrary(bytes));
  const name = `${source.label.replace("/", "-")}-${source.commit!.slice(0, 12)}.zip`;
  const written = await context.catalog.writeFile({ name, mediaType: "application/zip", dataBase64: bytes.toString("base64") });
  return { fileId: written.id, source, preview };
}

const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
/** The source the workspace reports; bounded, since it is shown to chats as untrusted metadata. */
export function sourceOf(value: unknown): BrandSource {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const kind = raw.kind === "github" || raw.kind === "bundled" ? raw.kind : "upload";
  const label = text(raw.label, 200) || (kind === "bundled" ? "Supplied brand packs" : "Uploaded ZIP");
  const source: BrandSource = { kind, label };
  if (kind === "github") {
    const repository = text(raw.repository, 500), ref = text(raw.ref, 200), commit = text(raw.commit, 40);
    if (/^https:\/\/github\.com\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(repository)) source.repository = repository;
    if (ref) source.ref = ref;
    if (/^[a-f0-9]{40}$/.test(commit)) source.commit = commit;
  }
  return source;
}

async function listKind(catalog: Catalog, kind: string) {
  const records: PluginCatalogRecord[] = [];
  let after: string | undefined;
  let revision = 0;
  do {
    const page = await catalog.read({ kind, limit: 200, ...(after ? { after } : {}) });
    records.push(...page.records); revision = page.revision; after = page.next ?? undefined;
  } while (after);
  return { records, revision };
}

/** Commits one record, re-reading the revision after a conflict (the workspace may have saved meanwhile). */
async function save(catalog: Catalog, state: { revision: number }, record: PluginCatalogRecordInput) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = await catalog.commit({ revision: state.revision, records: [record] });
    if (!("conflict" in result)) { state.revision = result.revision; return; }
    state.revision = (await catalog.read({ ids: [] })).revision;
  }
  throw new BrandkitError("Your brand library kept changing during the import. Try again.", "conflict");
}

const MEDIA_TYPES: Record<string, string> = {
  json: "application/json", md: "text/markdown", txt: "text/plain", css: "text/css", csv: "text/csv", svg: "image/svg+xml",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif", ico: "image/x-icon",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", pdf: "application/pdf", zip: "application/zip",
};
const mediaType = (path: string) => MEDIA_TYPES[path.split(".").pop()!.toLowerCase()] ?? "application/octet-stream";

interface Item { key: string; pack: ParsedPack; source: BrandSource; importedAt: string; pending?: PendingBrandData; exported: Buffer; stored: number }

/** Bytes an import writes for one brand: each distinct file once, plus its portable ZIP. */
function storedBytes(pack: ParsedPack, exported: Buffer) {
  const seen = new Set<string>();
  let total = exported.length;
  for (const [, bytes] of [...pack.files].slice(0, MAX_REFERENCE_FILES)) {
    const hash = sha256(bytes);
    if (!seen.has(hash)) { seen.add(hash); total += bytes.length; }
  }
  return total;
}

function prepare(key: string, pack: ParsedPack, source: BrandSource, importedAt: string, pending?: PendingBrandData): Item {
  const exported = exportBrandkitArchive(pack);
  const stored = storedBytes(pack, exported);
  if (stored > MAX_BRAND_STORED_BYTES) {
    throw new BrandkitError(`${pack.brand.name} needs ${formatMiB(stored)} for its files and ZIP; Brandkits stores at most ${MAX_BRAND_STORED_MIB} MiB per brand, because a plugin worker writes at most that much in one run.`, "limit_exceeded");
  }
  return { key, pack, source, importedAt, pending, exported, stored };
}

function recordData(item: Item, warnings: string[]): BrandRecordData {
  const { pack } = item;
  return {
    key: item.key, id: pack.brand.id, name: pack.brand.name, version: brandVersion(pack.brand), root: pack.root, sha256: sha256(pack.archive),
    fileCount: pack.files.size, bytes: [...pack.files.values()].reduce((n, bytes) => n + bytes.length, 0),
    warnings, source: item.source, importedAt: item.importedAt, colors: brandSwatches(pack.brand),
  };
}

/** Writes one brand's files and ZIP attached to its record, then marks it loaded. */
async function store(catalog: Catalog, state: { revision: number }, item: Item) {
  const { pack, key } = item;
  const base = recordData(item, pack.warnings);
  await save(catalog, state, { id: key, kind: IMPORTING_KIND, title: pack.brand.name, data: { ...base, ...(item.pending ? { pending: item.pending } : {}) } });
  const byHash = new Map<string, string>();
  const files: Array<{ path: string; fileId: string }> = [];
  const notStored: string[] = [];
  let chars = 0, skipped = 0;
  for (const [path, bytes] of pack.files) {
    const entryChars = path.length + 80;
    if (files.length >= MAX_REFERENCE_FILES || chars + entryChars > REFERENCE_FILES_CHARS) { skipped++; continue; }
    const hash = sha256(bytes);
    let fileId = byHash.get(hash);
    if (!fileId) {
      try { fileId = (await catalog.writeFile({ recordId: key, name: path.split("/").pop()!, mediaType: mediaType(path), dataBase64: bytes.toString("base64") })).id; }
      catch (error) {
        if (!(error instanceof WorkerHostError)) throw error;
        notStored.push(path); skipped++; continue;
      }
      byHash.set(hash, fileId);
    }
    files.push({ path, fileId }); chars += entryChars;
  }
  const archive = await catalog.writeFile({ recordId: key, name: `${pack.brand.id}.zip`, mediaType: "application/zip", dataBase64: item.exported.toString("base64") });
  const warnings = [...pack.warnings];
  if (skipped) warnings.push(`${skipped} of ${pack.files.size} files are only in the brand ZIP${notStored.length ? ` (Zoer refused ${notStored.slice(0, 3).join(", ")}${notStored.length > 3 ? ", …" : ""})` : ""}. Chats copy the ZIP to use them.`);
  const data: BrandRecordData = {
    ...base, warnings,
    reference: {
      description: referenceDescription(base.version, item.source),
      context: referenceContext({ key, pack, version: base.version, sha256: base.sha256, source: item.source, warnings, importedAt: item.importedAt }),
      files, archive: { fileId: archive.id, name: `${pack.brand.id}.zip` },
    },
  };
  await save(catalog, state, { id: key, kind: BRAND_KIND, title: pack.brand.name, data: data as unknown as Record<string, unknown> });
  return { key, name: pack.brand.name, fileCount: files.length, skippedFiles: skipped };
}

function keysOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_BRANDS || value.some(key => typeof key !== "string" || !KEY.test(key))) throw new BrandkitError("Choose one or more brands from this preview.", "invalid_input");
  return [...new Set(value as string[])];
}

/** Pending data of a `brand-pending` record, or of an interrupted import of one. */
function pendingOf(record: PluginCatalogRecord | undefined): PendingBrandData | null {
  const data = record?.kind === PENDING_KIND ? record.data : record?.kind === IMPORTING_KIND ? (record.data as { pending?: unknown }).pending : undefined;
  if (!data || typeof data !== "object") return null;
  const pending = data as Record<string, unknown>;
  if (typeof pending.fileId !== "string" || !FILE_ID.test(pending.fileId)) return null;
  const optional = (field: "root" | "name" | "id" | "version", max: number) => typeof pending[field] === "string" ? { [field]: (pending[field] as string).slice(0, max) } : {};
  return {
    fileId: pending.fileId, ...optional("root", 512), source: sourceOf(pending.source),
    importedAt: typeof pending.importedAt === "string" ? pending.importedAt.slice(0, 40) : new Date().toISOString(),
    ...optional("name", 200), ...optional("id", 64), ...optional("version", 100),
  };
}

async function importAction(context: WorkerContext): Promise<ImportResult> {
  const { catalog } = context;
  const input = (context.request.input ?? {}) as { fileId?: unknown; keys?: unknown; source?: unknown };
  const keys = keysOf(input.keys);
  const selected = new Set(keys);
  const [brands, importing, pendingRecords] = [await listKind(catalog, BRAND_KIND), await listKind(catalog, IMPORTING_KIND), await listKind(catalog, PENDING_KIND)];
  const state = { revision: pendingRecords.revision };
  const all = [...brands.records, ...importing.records, ...pendingRecords.records];
  const byId = new Map(all.map(record => [record.id, record]));
  if (new Set(all.map(record => record.id).filter(id => !selected.has(id))).size + keys.length > MAX_BRANDS) {
    throw new BrandkitError(`Keep at most ${MAX_BRANDS} loaded brands. Remove an unused version before adding more.`, "limit_exceeded");
  }
  const result: ImportResult = { imported: [], remaining: [], failed: [], consumedFileIds: [] };
  const items: Item[] = [];
  const unchanged: Array<{ key: string; source: BrandSource; importedAt: string }> = [];
  if (input.fileId !== undefined) {
    // An upload, GitHub snapshot or supplied pack the person previewed: everything or nothing.
    const archive = await readOriginal(catalog, fileIdOf(input.fileId));
    const packs = parseBrandLibrary(archive);
    const source = sourceOf(input.source);
    const importedAt = new Date().toISOString();
    for (const key of keys) {
      const pack = packs.find(candidate => candidate.key === key);
      if (!pack) throw new BrandkitError("Choose one or more brands from this preview.", "invalid_input");
      const existing = byId.get(key);
      // The key hashes the archive bytes, so a loaded brand with this key already has these files.
      if (existing?.kind === BRAND_KIND && (existing.data as unknown as BrandRecordData).reference) unchanged.push({ key, source, importedAt });
      else items.push(prepare(key, pack, source, importedAt));
    }
  } else {
    // Brands moved from Zoer's former built-in library. One failure does not stop the others.
    const parsed = new Map<string, ParsedPack[] | Error>();
    for (const key of keys) {
      const pending = pendingOf(byId.get(key));
      if (!pending) { result.failed.push({ key, error: "This brand is not waiting to be moved." }); continue; }
      try {
        let packs = parsed.get(pending.fileId);
        if (!packs) {
          try { packs = parseBrandLibrary(await readOriginal(catalog, pending.fileId)); } catch (error) { packs = error as Error; }
          parsed.set(pending.fileId, packs);
        }
        if (packs instanceof Error) throw packs;
        const pack = packs.find(candidate => candidate.key === key && (pending.root === undefined || candidate.root === pending.root));
        if (!pack) throw new BrandkitError("The saved original no longer contains this brand version.", "not_found");
        items.push(prepare(key, pack, pending.source, pending.importedAt, pending));
      } catch (error) {
        if (!(error instanceof WorkerHostError)) throw error;
        result.failed.push({ key, error: error.message });
      }
    }
  }
  for (const entry of unchanged) {
    const existing = byId.get(entry.key)!;
    await save(catalog, state, { id: entry.key, kind: BRAND_KIND, title: existing.title, data: { ...existing.data, source: entry.source, importedAt: entry.importedAt } });
    result.imported.push({ key: entry.key, name: existing.title, fileCount: ((existing.data as unknown as BrandRecordData).reference?.files ?? []).length, skippedFiles: 0 });
  }
  let written = 0;
  for (const [index, item] of items.entries()) {
    // One run writes at most one brand budget; the workspace runs the action again for the rest.
    if ((written > 0 && written + item.stored > MAX_BRAND_STORED_BYTES) || context.pauseRequested) {
      result.remaining.push(...items.slice(index).map(rest => rest.key));
      break;
    }
    result.imported.push(await store(catalog, state, item));
    written += item.stored;
  }
  // An original is consumed once no pending brand that is not imported yet still needs it.
  const done = new Set(result.imported.map(entry => entry.key));
  const needed = new Set(all.filter(record => !done.has(record.id)).map(record => pendingOf(record)?.fileId).filter(Boolean));
  result.consumedFileIds = [...new Set(items.filter(item => item.pending && done.has(item.key)).map(item => item.pending!.fileId))].filter(id => !needed.has(id));
  return result;
}

export async function brandkitAction(context: WorkerContext) {
  switch (context.request.action.id) {
    case "brands.preview": return previewAction(context);
    case "brands.fetch-github": return fetchGithubAction(context);
    case "brands.import": return importAction(context);
    default: throw new WorkerHostError(`Unsupported action ${context.request.action.id}.`, "invalid_request");
  }
}
