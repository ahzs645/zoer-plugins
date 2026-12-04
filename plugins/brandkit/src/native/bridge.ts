/**
 * Every host call the workspace makes. Method names and action IDs stay string literals so
 * `bun run conformance` can check them against the host's bridge and this plugin's manifest.
 */
import type { PluginCatalogListResult, PluginCatalogRecord, PluginFileListResult, PluginFileRecord, PluginOperatorAssetsListResult, PluginWorkspaceRun } from "@zoer/api-types";
import { BRAND_KIND, IMPORTING_KIND, PENDING_KIND, type BrandSource, type FetchGithubResult, type ImportResult, type PreviewResult } from "../model";

/** What Zoer passes a packaged native workspace (frontend/src/plugins/native-workspace.ts). */
export type NativeHost = {
  request(method: string, input?: unknown): Promise<any>;
  subscribe(listener: (event: string, result: any) => void): () => void;
};

const TERMINAL = new Set(["succeeded", "failed", "cancelled", "outcome_unknown"]);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export interface Library { revision: number; brands: PluginCatalogRecord[]; importing: PluginCatalogRecord[]; pending: PluginCatalogRecord[] }

export function createBridge(host: NativeHost, options: { pollMs?: number; timeoutMs?: number } = {}) {
  /** Polls a run until it ends; returns its output or throws its error. */
  async function waitRun(started: { run?: { id: string }; id?: string } | undefined, timeoutMs = options.timeoutMs ?? 15 * 60_000): Promise<unknown> {
    const id = started?.run?.id ?? started?.id;
    if (!id) throw new Error("Zoer did not start the request.");
    const deadline = Date.now() + timeoutMs;
    let delay = options.pollMs ?? 500;
    for (;;) {
      // Zoer answers `run` with `{ run }` (GET /api/extensions/:id/workspace/runs/:runId).
      const answer = await host.request("run", { id }) as { run?: PluginWorkspaceRun } | undefined;
      const run = answer?.run;
      if (!run?.status) throw new Error("Zoer returned no run for this request.");
      if (TERMINAL.has(run.status)) {
        if (run.status === "succeeded") return run.output;
        throw new Error(run.error || run.statusReason || "The Brandkits request failed.");
      }
      if (Date.now() > deadline) throw new Error("Zoer is still working on this request. Check again shortly.");
      await sleep(delay);
      delay = Math.min(Math.round(delay * 1.5), 2_000);
    }
  }

  async function listKind(kind: string) {
    const records: PluginCatalogRecord[] = [];
    let after: string | undefined;
    let revision = 0;
    do {
      const page = await host.request("catalog.list", { kind, limit: 200, ...(after ? { after } : {}) }) as PluginCatalogListResult;
      records.push(...page.records); revision = page.revision; after = page.next ?? undefined;
    } while (after);
    return { records, revision };
  }

  async function recordFiles(recordId: string) {
    const files: PluginFileRecord[] = [];
    let after: string | undefined;
    do {
      const page = await host.request("catalog.files.list", { recordId, limit: 200, ...(after ? { after } : {}) }) as PluginFileListResult;
      files.push(...page.files); after = page.next ?? undefined;
    } while (after);
    return files;
  }

  async function deleteFile(id: string) {
    await host.request("catalog.files.delete", { id });
  }

  return {
    async library(): Promise<Library> {
      const [brands, importing, pending] = [await listKind(BRAND_KIND), await listKind(IMPORTING_KIND), await listKind(PENDING_KIND)];
      return { revision: pending.revision, brands: brands.records, importing: importing.records, pending: pending.records };
    },
    /** Stores a ZIP as an unattached catalog file: the draft a preview and an import read. */
    async upload(file: Blob, name: string): Promise<PluginFileRecord> {
      return await host.request("catalog.files.put", { file, name, mediaType: "application/zip" }) as PluginFileRecord;
    },
    deleteFile,
    async readFile(id: string): Promise<Blob> {
      return await host.request("catalog.files.read", { id }) as Blob;
    },
    async preview(fileId: string): Promise<PreviewResult> {
      return await waitRun(await host.request("action", { actionId: "brands.preview", input: { fileId } })) as PreviewResult;
    },
    async fetchGithub(repository: string, ref?: string): Promise<FetchGithubResult> {
      return await waitRun(await host.request("action", { actionId: "brands.fetch-github", input: { repository, ...(ref ? { ref } : {}) } })) as FetchGithubResult;
    },
    /** One import run. Use `importAll` to continue until every key is done. */
    async importRun(input: { fileId?: string; keys: string[]; source?: BrandSource }): Promise<ImportResult> {
      return await waitRun(await host.request("action", { actionId: "brands.import", input })) as ImportResult;
    },
    /**
     * Deletes a brand: its files are listed first (they stay attached to the record ID), then the
     * record is deleted, then each file.
     */
    async removeBrand(key: string) {
      const files = await recordFiles(key);
      for (let attempt = 0; ; attempt++) {
        const { revision } = await host.request("catalog.list", { kind: BRAND_KIND, limit: 1 }) as PluginCatalogListResult;
        const result = await host.request("catalog.commit", { revision, deletes: [key] }) as { conflict?: boolean };
        if (!result?.conflict) break;
        if (attempt === 3) throw new Error("Your brand library kept changing. Try again.");
      }
      for (const file of files) await deleteFile(file.id);
    },
    /** Deletes files attached to a record that its reference no longer names (an interrupted or repeated import). */
    async pruneFiles(key: string, keep: Set<string>) {
      for (const file of await recordFiles(key)) if (!keep.has(file.id)) await deleteFile(file.id);
    },
    async listAssets(): Promise<PluginOperatorAssetsListResult> {
      return await host.request("assets.list", {}) as PluginOperatorAssetsListResult;
    },
    async readAsset(path: string): Promise<Blob> {
      return await host.request("assets.read", { path }) as Blob;
    },
  };
}

export type Bridge = ReturnType<typeof createBridge>;
