/**
 * Supplied packs: operator assets (`PLUGIN_ASSETS_DIR/brandkit/`, bridge `assets.list` /
 * `assets.read`) holding a brandkit-catalog v1 `catalog.json` and the pack ZIPs it lists, such as
 * `packs/<id>.zip`. Catalog rules come from the pinned upstream contract. A pack is offered only
 * when its catalog entry names a local asset with a SHA-256 and size, and its bytes are checked
 * against both before anything is uploaded.
 */
import { catalogEntriesForPath, catalogProblems, verifyCatalogEntry, type CatalogEntry, type PackCatalog } from "../../vendor/brandkit/host.js";
import { MAX_PACK_BYTES } from "../model";
import type { Bridge } from "./bridge";

export interface SuppliedPack { id: string; name: string; path: string; sha256: string; bytes: number; brandVersion?: string; description?: string; entry: CatalogEntry }

/** The offered packs, or none when the server has no assets (or predates the assets bridge). */
export async function suppliedPacks(bridge: Pick<Bridge, "listAssets" | "readAsset">): Promise<SuppliedPack[]> {
  let assets: Array<{ path: string; bytes: number }>;
  try { assets = (await bridge.listAssets()).assets; } catch { return []; }
  if (!assets.some(asset => asset.path === "catalog.json")) return [];
  let catalog: unknown;
  try { catalog = JSON.parse(await (await bridge.readAsset("catalog.json")).text()); }
  catch { throw new Error("The supplied brand catalog is not readable JSON."); }
  if (catalogProblems(catalog).length) throw new Error("The supplied brand catalog is not a valid brandkit-catalog v1 file.");
  const packs: SuppliedPack[] = [];
  for (const asset of assets) {
    if (!/\.zip$/i.test(asset.path)) continue;
    for (const entry of catalogEntriesForPath(catalog as PackCatalog, "catalog.json", asset.path)) {
      if (typeof entry.sha256 !== "string" || typeof entry.bytes !== "number") continue;
      packs.push({ id: entry.id, name: typeof entry.name === "string" && entry.name.trim() ? entry.name.slice(0, 200) : entry.id, path: asset.path, sha256: entry.sha256.toLowerCase(), bytes: entry.bytes,
        ...(typeof entry.brandVersion === "string" ? { brandVersion: entry.brandVersion.slice(0, 100) } : {}),
        ...(typeof entry.description === "string" ? { description: entry.description.slice(0, 300) } : {}), entry });
    }
  }
  return packs.sort((a, b) => a.name.localeCompare(b.name));
}

async function sha256Hex(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Reads a supplied pack and checks it against its catalog entry; throws on any difference. */
export async function readSuppliedPack(bridge: Pick<Bridge, "readAsset">, pack: SuppliedPack): Promise<File> {
  if (pack.bytes > MAX_PACK_BYTES) throw new Error("This supplied pack is larger than 20 MiB, the most Brandkits can import.");
  const blob = await bridge.readAsset(pack.path);
  const bytes = await blob.arrayBuffer();
  try { verifyCatalogEntry(pack.entry, { sha256: await sha256Hex(bytes), bytes: bytes.byteLength, id: pack.id }); }
  catch { throw new Error(`${pack.name} failed its catalog checksum. Ask the server operator to check the supplied packs.`); }
  return new File([bytes], pack.path.split("/").pop()!, { type: "application/zip" });
}
