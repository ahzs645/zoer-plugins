/**
 * The three isolated actions. Every request goes to the user's `home` endpoint
 * (`<origin>/api/<route>`); Zoer adds `Authorization: Bearer <token>` host-side, so the worker
 * never sees the token, and refuses any route or method the manifest does not declare or whose
 * effect exceeds the action's (the read action cannot call a service).
 *
 * Write actions run only after the person approved them in Zoer. They re-read the entity and
 * the service list right before the single service call, exactly as the former host
 * integration did, and never retry the call.
 */
import { WorkerHostError, type WorkerContext, type WorkerNetworkResponse } from "@zoer/plugin-sdk";
import {
  ACCEPTED_MESSAGE, API_PREFIX, ENDPOINT_ALIAS, HomeRefusal, buildOverview, changeSummary, checkChange, serviceData, statusMessage, validateHomeAssistantChange,
  type ChangeResult, type Overview,
} from "./model";

interface Endpoint { id: string; origin: string; label: string; generation: string }
interface PinInput { endpointId?: unknown; generation?: unknown }

/** Host refusals that happen before anything is sent to Home Assistant. */
const NOT_SENT = new Set(["endpoint_unbound", "endpoint_changed", "endpoint_route_denied", "endpoint_address_denied", "resource_unbound", "resource_access_denied", "invalid_request"]);

/** The connected endpoint: the one the input names, or the alias's only endpoint. */
export function resolveEndpoint(context: WorkerContext, input: PinInput): Endpoint {
  const endpoints = context.network.grant?.endpoints?.find(entry => entry.alias === ENDPOINT_ALIAS)?.endpoints ?? [];
  const wanted = typeof input.endpointId === "string" && input.endpointId ? input.endpointId : null;
  const endpoint = wanted ? endpoints.find(entry => entry.id === wanted) : endpoints[0];
  if (!endpoint) {
    throw new WorkerHostError(wanted ? "This Home Assistant connection is no longer available. Reconnect it in the Home Assistant workspace." : "Connect Home Assistant in its Zoer workspace first.", "endpoint_unbound");
  }
  return endpoint;
}

function client(context: WorkerContext, endpoint: Endpoint, input: PinInput) {
  // A generation from the UI pins the request to the token the person saw; a replaced token fails with endpoint_changed.
  const generation = typeof input.generation === "string" && input.generation ? input.generation : endpoint.generation;
  const base = `${endpoint.origin.replace(/\/+$/, "")}${API_PREFIX}`;
  const send = (path: string, init: { method?: string; json?: unknown } = {}) => context.network.fetch({
    url: base + path, method: init.method ?? "GET", headers: { accept: "application/json" },
    ...(init.json !== undefined ? { json: init.json } : {}),
    auth: { type: "endpoint", endpointId: endpoint.id, generation },
  });
  const parse = (response: WorkerNetworkResponse) => {
    try { return JSON.parse(response.body); } catch { throw new HomeRefusal("This address did not return a Home Assistant JSON response.", "home_assistant_invalid"); }
  };
  return {
    async get(path: string, notFound?: () => never) {
      const response = await send(path);
      if (response.status === 404 && notFound) notFound();
      if (!response.ok) throw new HomeRefusal(statusMessage(response.status), "home_assistant_rejected");
      return parse(response);
    },
    /** One service call. Never retried: a failure after sending may still have changed the home. */
    async call(path: string, data: unknown) {
      let response: WorkerNetworkResponse;
      try { response = await send(path, { method: "POST", json: data }); }
      catch (error) {
        if (error instanceof WorkerHostError && NOT_SENT.has(error.code)) throw error;
        throw new HomeRefusal(`Zoer could not confirm that Home Assistant received the action (${error instanceof Error ? error.message : "request failed"}). Refresh and check the entity before trying again; Zoer does not retry it.`, "write_unverified");
      }
      if (!response.ok) throw new HomeRefusal(`${statusMessage(response.status)} Refresh and check the entity before trying again.`, "home_assistant_rejected");
    },
  };
}

/** `home.inspect`: config, states and services, sanitized into the host's overview shape. */
export async function inspect(context: WorkerContext): Promise<Overview> {
  const input = (context.request.input ?? {}) as PinInput & { query?: unknown; limit?: unknown };
  const endpoint = resolveEndpoint(context, input);
  const ha = client(context, endpoint, input);
  // network.fetch calls share one rotating ticket, so they run one after another.
  const config = await ha.get("config");
  const states = await ha.get("states");
  const services = await ha.get("services");
  return buildOverview({
    config, states, services, endpoint,
    query: typeof input.query === "string" ? input.query : "",
    limit: typeof input.limit === "number" ? input.limit : undefined,
  });
}

/** `home.switch` and `home.update.install`: re-check, then one service call. */
export async function change(context: WorkerContext): Promise<ChangeResult> {
  const raw = (context.request.input ?? {}) as PinInput & Record<string, unknown>;
  const install = context.request.action.id === "home.update.install";
  const input = validateHomeAssistantChange({
    entityId: raw.entityId,
    operation: install ? "install_update" : raw.operation,
    ...(install ? { expectedVersion: raw.expectedVersion, ...(raw.backup !== undefined ? { backup: raw.backup } : {}) } : {}),
  });
  const endpoint = resolveEndpoint(context, raw);
  const ha = client(context, endpoint, raw);
  const state = await ha.get(`states/${encodeURIComponent(input.entityId)}`, () => { throw new HomeRefusal("The selected entity is unavailable.", "entity_unavailable"); });
  const services = await ha.get("services");
  const target = checkChange(input, state, services);
  await ha.call(`services/${target.domain}/${target.service}`, serviceData(input, target));
  return { submitted: true, entityId: input.entityId, operation: input.operation, summary: changeSummary(input, target.name), message: ACCEPTED_MESSAGE };
}

/** The handler for all three actions (worker/home.js). */
export async function homeAction(context: WorkerContext) {
  const id = context.request.action.id;
  try {
    if (id === "home.inspect") return await inspect(context);
    if (id === "home.switch" || id === "home.update.install") return await change(context);
  } catch (error) {
    if (error instanceof HomeRefusal) throw new WorkerHostError(error.message, error.code);
    throw error;
  }
  throw new WorkerHostError(`Unsupported action ${id}.`, "invalid_request");
}
