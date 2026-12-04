/**
 * The three isolated actions. Each sends one POST `{ operation, data }` to the Societyer
 * transfer broker of one connected workspace (endpoint alias `workspace`). Zoer adds the
 * pairing key as `Authorization: Bearer …` host-side; the worker never sees it, and the
 * host refuses an operation whose effect exceeds the action's (`status` is read,
 * `settings` and `cancel` are external writes that the user approves).
 */
import { WorkerHostError, type WorkerContext } from "@zoer/plugin-sdk";
import type { NetworkFetchInput, NetworkFetchResult } from "./worker-network";
import { BROKER_PATH, ENDPOINT_ALIAS, type Settings } from "./model";

export type BrokerOperation = "status" | "settings" | "cancel";
const OPERATIONS: Record<string, BrokerOperation> = {
  "transcription.status": "status",
  "transcription.settings": "settings",
  "transcription.cancel": "cancel",
};
const REJECTED = "Societyer rejected the request. Check that the connection is enabled and the pairing key is current.";

export interface Network { fetch(input: NetworkFetchInput): Promise<NetworkFetchResult> }
interface ActionInput { endpointId?: string; generation?: string; settings?: Settings; jobId?: string }

/** Data sent with each operation; only the fields the broker reads. */
function operationData(operation: BrokerOperation, input: ActionInput) {
  if (operation === "settings") {
    if (!input.settings || typeof input.settings !== "object") throw new WorkerHostError("Choose the processing defaults to save.", "invalid_input");
    return { settings: input.settings };
  }
  if (operation === "cancel") {
    if (typeof input.jobId !== "string" || !input.jobId) throw new WorkerHostError("Choose the job to cancel.", "invalid_input");
    return { jobId: input.jobId };
  }
  return {};
}

export function transcriptionAction(network: Network) {
  return async (context: WorkerContext) => {
    const { request } = context;
    const operation = OPERATIONS[request.action.id];
    if (!operation) throw new WorkerHostError(`Unsupported action ${request.action.id}.`, "invalid_request");
    const input = (request.input ?? {}) as ActionInput;
    const grant = request.grants.network?.endpoints?.find(entry => entry.alias === ENDPOINT_ALIAS);
    const endpoint = grant?.endpoints.find(entry => entry.id === input.endpointId);
    if (!endpoint) throw new WorkerHostError("This workspace connection is no longer available. Reconnect it in Setup.", "endpoint_unbound");
    // A generation from the UI pins the request to the key the user saw; a replaced key fails with endpoint_changed.
    const generation = typeof input.generation === "string" && input.generation ? input.generation : endpoint.generation;
    const response = await network.fetch({
      url: `${endpoint.origin.replace(/\/+$/, "")}${BROKER_PATH}`,
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ operation, data: operationData(operation, input) }),
      auth: { type: "endpoint", endpointId: endpoint.id, generation },
    });
    if (response.status < 200 || response.status >= 300) throw new WorkerHostError(REJECTED, "broker_rejected");
    let answer: unknown;
    try { answer = response.body ? JSON.parse(response.body) : {}; } catch { throw new WorkerHostError("Societyer returned an unreadable answer.", "broker_invalid"); }
    if (!answer || typeof answer !== "object" || Array.isArray(answer)) throw new WorkerHostError("Societyer returned an unexpected answer.", "broker_invalid");
    return answer;
  };
}
