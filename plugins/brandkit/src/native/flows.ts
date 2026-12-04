/** Multi-step workspace operations, kept out of the component so they can be tested. */
import type { BrandRecordData, BrandSource, ImportResult } from "../model";
import type { Bridge } from "./bridge";

export interface ImportProgress { done: number; total: number }

/**
 * Runs `brands.import` until every key is imported (each run writes at most one brand budget),
 * deletes the originals the worker reports as consumed, then removes files a record no longer
 * references (left by an interrupted earlier import).
 */
export async function importAll(bridge: Pick<Bridge, "importRun" | "deleteFile" | "library" | "pruneFiles">, input: { fileId?: string; keys: string[]; source?: BrandSource }, onProgress: (progress: ImportProgress) => void = () => {}) {
  const imported: ImportResult["imported"] = [];
  const failed: ImportResult["failed"] = [];
  const total = input.keys.length;
  let keys = input.keys;
  onProgress({ done: 0, total });
  while (keys.length) {
    const result = await bridge.importRun({ ...input, keys });
    imported.push(...result.imported); failed.push(...result.failed);
    // Reported only after the brand record replaced its pending record.
    for (const id of result.consumedFileIds) await bridge.deleteFile(id).catch(() => undefined);
    onProgress({ done: imported.length + failed.length, total });
    if (result.remaining.length && !result.imported.length) throw new Error("Brandkits could not make progress with this import. Try again.");
    keys = result.remaining;
  }
  if (imported.length) {
    const library = await bridge.library();
    for (const entry of imported) {
      const record = library.brands.find(candidate => candidate.id === entry.key);
      const reference = (record?.data as BrandRecordData | undefined)?.reference;
      if (reference) await bridge.pruneFiles(entry.key, new Set([...reference.files.map(file => file.fileId), reference.archive.fileId])).catch(() => undefined);
    }
  }
  return { imported, failed };
}

/** Saves a Blob under a file name through a temporary link. */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = name; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
