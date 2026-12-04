/**
 * Portable brand ZIPs (ported from Zoer's backend/src/brandkits/export.ts). Standalone packs keep
 * their original bytes; folder brands are exported with only their own files and aliases, never
 * sibling brands or unrelated repository files.
 */
import { zipSync, type Zippable } from "fflate";
import { MAX_PACK_BYTES, MAX_PACK_MIB } from "./model";
import { BrandkitError, type ParsedPack } from "./packs";

/** Files that are already compressed are stored, as upstream does (vendor/brandkit/format.js STORED). */
const STORED = /\.(png|jpe?g|webp|gif|avif|woff2?|zip|pdf|mp4|webm|mov|docx|pptx|xlsx|gz|ico)$/i;
/**
 * Fixed DOS timestamp. fflate encodes local-time fields, so a local-time Date gives the same bytes
 * in every time zone (1980-01-01 12:00).
 */
const MTIME = new Date(1980, 0, 1, 12, 0, 0);

export function exportBrandkitArchive(pack: ParsedPack): Buffer {
  if (pack.exportOriginal) return pack.archive;
  const entries: Zippable = {};
  for (const path of [...pack.archiveFiles].sort()) {
    entries[path] = [pack.files.get(path)!, { level: STORED.test(path) ? 0 : 6, mtime: MTIME }];
  }
  const zipped = zipSync(entries);
  if (zipped.byteLength > MAX_PACK_BYTES) throw new BrandkitError(`The selected brand export exceeds ${MAX_PACK_MIB} MiB.`, "limit_exceeded");
  return Buffer.from(zipped.buffer, zipped.byteOffset, zipped.byteLength);
}
