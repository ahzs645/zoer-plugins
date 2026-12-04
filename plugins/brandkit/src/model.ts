/**
 * Shapes and limits shared by the worker and the native workspace. No runtime imports, so the
 * browser bundle can use it.
 */

/** Largest pack ZIP or GitHub snapshot: plugin workers read and write at most 20 MiB per file. */
export const MAX_PACK_MIB = 20;
export const MAX_PACK_BYTES = MAX_PACK_MIB * 1024 * 1024;
/** Brands per import and loaded brands per person. */
export const MAX_BRANDS = 100;
/**
 * Bytes one brand stores: its files plus its portable ZIP. Workers send written bytes to Zoer
 * as base64 within a 64 MiB output budget, so one import run writes at most this much.
 */
export const MAX_BRAND_STORED_MIB = 40;
export const MAX_BRAND_STORED_BYTES = MAX_BRAND_STORED_MIB * 1024 * 1024;
/** Files of one brand a chat can list and read (`CHAT_REFERENCE_RECORD_LIMITS.files`). */
export const MAX_REFERENCE_FILES = 2_000;

export const BRAND_KIND = "brand";
/** A brand whose files are being written; it becomes `brand` when the import finishes. */
export const IMPORTING_KIND = "brand-importing";
/** A brand moved from Zoer's former built-in library, waiting for `brands.import`. */
export const PENDING_KIND = "brand-pending";

export interface BrandSource { kind: "upload" | "github" | "bundled"; label: string; repository?: string; ref?: string; commit?: string }

/** One brand found in an archive (`brands.preview`). */
export interface PreviewBrand { key: string; id: string; name: string; version: string; fileCount: number; warnings: string[]; colors: string[] }
export interface PreviewResult { brands: PreviewBrand[]; sha256: string; bytes: number }
export interface FetchGithubResult { fileId: string; source: BrandSource & { kind: "github" }; preview: PreviewResult }

/** `data.reference` of a brand record (the host's `ChatReferenceRecordData`). */
export interface BrandReference {
  description: string;
  context: Record<string, unknown>;
  files: Array<{ path: string; fileId: string }>;
  archive: { fileId: string; name: string };
}

/** `data` of a `brand` record (id = key, title = brand name). */
export interface BrandRecordData {
  key: string;
  id: string;
  name: string;
  version: string;
  /** Folder of brand.json inside the original archive ("" for a standalone pack). */
  root: string;
  /** SHA-256 of the original archive the brand came from (the nested pack ZIP for catalogued packs). */
  sha256: string;
  fileCount: number;
  bytes: number;
  warnings: string[];
  source: BrandSource;
  importedAt: string;
  colors: string[];
  /** Present on finished imports. */
  reference?: BrandReference;
  /** Present while a migrated brand is being imported, so an interrupted run can be retried. */
  pending?: PendingBrandData;
}

/**
 * `data` of a `brand-pending` record (id = key, title = brand name), created by Zoer's migration
 * together with one unattached `<id>.zip` original per record. `brands.import` overwrites the
 * record with the `brand` record of the same ID; the workspace deletes the original afterwards.
 */
export interface PendingBrandData { fileId: string; root?: string; source: BrandSource; importedAt: string; name?: string; id?: string; version?: string }

export interface ImportedBrand { key: string; name: string; fileCount: number; skippedFiles: number }
export interface ImportResult {
  imported: ImportedBrand[];
  /** Keys not imported in this run because its write budget is spent; run again with them. */
  remaining: string[];
  /** Pending keys that could not be imported, with the reason. Their pending records stay. */
  failed: Array<{ key: string; error: string }>;
  /** Unattached originals no pending record needs any more; the workspace deletes them. */
  consumedFileIds: string[];
}

export const formatMiB = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
