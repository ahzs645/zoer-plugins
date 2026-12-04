import { WorkerHostError, type WorkerContext } from "@zoer/plugin-sdk";

/** One search result row; the Hub adapter returns many more fields, the plugin keeps these. */
export interface HubRow { id: string; downloads: number; likes: number }

const OPERATIONS: Record<string, "models.list" | "datasets.list"> = {
  "models.search": "models.list",
  "datasets.search": "datasets.list",
};

/**
 * `models.search` and `datasets.search`: one call to the host's Hugging Face adapter
 * (alias `hub`) through the run-bound ticket. Every failure is reported as
 * `adapter_failed`, not retryable.
 */
export async function search(context: WorkerContext): Promise<{ rows: HubRow[] }> {
  try {
    const { request } = context;
    if (!request.grants.adapters?.some(grant => grant.alias === "hub")) throw new Error("Connect and grant a Hugging Face adapter in Settings → Adapters.");
    const operation = OPERATIONS[request.action.id] ?? "datasets.list";
    const input = (request.input ?? {}) as { search?: string; limit?: number };
    const result = await context.adapter("hub").invoke<unknown>(operation, { search: input.search ?? "", limit: input.limit ?? 5 });
    const rows = Array.isArray(result) ? result : ((result as { models?: unknown; datasets?: unknown } | null)?.models ?? (result as { datasets?: unknown } | null)?.datasets ?? []);
    if (!Array.isArray(rows)) throw new Error("Unexpected Hub result.");
    return {
      rows: rows.slice(0, 50).map((row: Record<string, unknown>) => ({
        id: String(row.id ?? row.modelId ?? ""),
        downloads: Number(row.downloads ?? 0),
        likes: Number(row.likes ?? 0),
      })),
    };
  } catch (error) {
    throw new WorkerHostError(error instanceof Error && error.message ? error.message : "Adapter call failed.", "adapter_failed");
  }
}
