/**
 * Shapes and rules shared by the worker and the workspace UI. No host or SDK imports.
 *
 * Ported from Zoer's former host integration (backend/src/home-assistant.ts): the entity
 * sanitizer, the change validation and the readiness checks keep its rules and messages.
 */
export const ENDPOINT_ALIAS = "home";
/** The endpoint's `pathPrefix`; every request goes to `<origin>/api/<route>`. */
export const API_PREFIX = "/api/";
/** Domains the on/off action may change. */
export const SWITCH_DOMAINS = ["light", "switch", "input_boolean", "automation"] as const;
/** Integrations the inventory names when Home Assistant has them loaded. */
export const INTEGRATIONS_OF_INTEREST = ["zha", "mqtt", "lutron_caseta", "smlight", "zwave_js", "hassio"] as const;
export const LIMITATIONS = "Entity states are not a physical-device count or a coordinator backup. Automation/dashboard editing and radio migration are not automated in this version.";
export const ACCEPTED_MESSAGE = "Home Assistant accepted the action. Refresh to verify the resulting state or installed version; acceptance does not mean an update has finished.";
/** Default and largest number of entities `home.inspect` returns. */
export const DEFAULT_ENTITY_LIMIT = 200;
export const MAX_ENTITY_LIMIT = 5000;
/** Where Zoer opens this plugin's workspace. */
export const WORKSPACE_ROUTE = "/#/plugin-workspace/home-assistant";
/** Home Assistant `UpdateEntityFeature` bits. */
export const UPDATE_FEATURES = { install: 1, specificVersion: 2, backup: 8 } as const;
/** Long-lived access tokens: 16–4096 printable characters without spaces (same rule as the manifest `keyPattern`). */
export const TOKEN_PATTERN = /^[\x21-\x7e]{16,4096}$/;
const ENTITY_ID = /^[a-z_]+\.[a-z0-9_]+$/;
const KEPT_ATTRIBUTES = ["friendly_name", "unit_of_measurement", "device_class", "supported_features", "installed_version", "latest_version", "in_progress", "auto_update", "title"] as const;

type Json = Record<string, any>;
export type Scalar = string | number | boolean | null;
export interface Entity { entityId: string; state: string; lastUpdated: string; attributes: Partial<Record<(typeof KEPT_ATTRIBUTES)[number], Scalar>> }
export type SwitchOperation = "turn_on" | "turn_off";
export type Operation = SwitchOperation | "install_update";
export interface Change { entityId: string; operation: Operation; expectedVersion?: string; backup?: boolean }

export interface Overview {
  configured: true;
  endpointId: string;
  generation: string;
  url: string;
  label: string;
  version: string;
  checkedAt: string;
  entities: Entity[];
  updates: Entity[];
  entityCount: number;
  unavailableCount: number;
  integrations: string[];
  services: string[];
  limitations: string;
  matchedEntities: number;
  truncated: boolean;
  workspace: string;
}

export interface ChangeResult { submitted: true; entityId: string; operation: Operation; summary: string; message: string }

/** A refusal with a stable code; the worker reports it as a WorkerHostError. */
export class HomeRefusal extends Error {
  constructor(message: string, readonly code = "home_assistant_refused") {
    super(message);
    this.name = "HomeRefusal";
  }
}
const refuse = (message: string, code?: string): never => { throw new HomeRefusal(message, code); };

/** Keeps the entity ID, state, last update and a short allowlist of scalar attributes; drops everything else. */
export function sanitizeHomeAssistantStates(value: unknown): Entity[] {
  if (!Array.isArray(value)) return refuse("Home Assistant returned an invalid entity inventory.", "home_assistant_invalid");
  return value.filter(s => s && typeof s.entity_id === "string").map(s => {
    const a = s.attributes ?? {};
    const attributes: Json = {};
    for (const key of KEPT_ATTRIBUTES)
      if (["string", "number", "boolean"].includes(typeof a[key]) || a[key] === null) attributes[key] = a[key];
    return { entityId: s.entity_id, state: String(s.state), lastUpdated: String(s.last_updated ?? ""), attributes };
  });
}

/** `[{ domain, services: { name: {...} } }]` → `["domain.name", …]`. */
export function serviceNames(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap(d => Object.keys(d?.services ?? {}).map(s => `${d.domain}.${s}`)) : [];
}

export const entityName = (entity: Pick<Entity, "entityId" | "attributes">) => String(entity.attributes.friendly_name ?? entity.entityId);
export const matchesQuery = (entity: Entity, query: string) => !query || `${entity.entityId} ${entity.attributes.friendly_name ?? ""}`.toLowerCase().includes(query.toLowerCase());

/** The inventory `home.inspect` returns: the host's overview plus the chat tool's query filter and cap. */
export function buildOverview(input: { config: any; states: unknown; services: unknown; endpoint: { id: string; origin: string; label: string; generation: string }; query?: string; limit?: number; now?: Date }): Overview {
  const config = input.config;
  if (!config || typeof config !== "object" || typeof config.version !== "string") refuse("The address did not identify itself as Home Assistant.", "home_assistant_invalid");
  const entities = sanitizeHomeAssistantStates(input.states);
  const query = String(input.query ?? "").trim();
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? DEFAULT_ENTITY_LIMIT), 1), MAX_ENTITY_LIMIT);
  const matches = entities.filter(entity => matchesQuery(entity, query));
  return {
    configured: true,
    endpointId: input.endpoint.id, generation: input.endpoint.generation, url: input.endpoint.origin, label: input.endpoint.label,
    version: String(config.version), checkedAt: (input.now ?? new Date()).toISOString(),
    entities: matches.slice(0, limit),
    updates: entities.filter(e => e.entityId.startsWith("update.")),
    entityCount: entities.length,
    unavailableCount: entities.filter(e => e.state === "unavailable").length,
    integrations: (Array.isArray(config.components) ? config.components as unknown[] : []).filter((x): x is string => typeof x === "string" && (INTEGRATIONS_OF_INTEREST as readonly string[]).includes(x)),
    services: serviceNames(input.services),
    limitations: LIMITATIONS,
    matchedEntities: matches.length,
    truncated: matches.length > limit,
    workspace: WORKSPACE_ROUTE,
  };
}

/** Input validation for both write actions (the host's `validateHomeAssistantChange`, without its plan revision). */
export function validateHomeAssistantChange(value: any): Change {
  if (!value || typeof value.entityId !== "string" || !ENTITY_ID.test(value.entityId)) return refuse("Choose an entity from the current Home Assistant connection.", "invalid_input");
  const domain = value.entityId.split(".")[0];
  if (!["turn_on", "turn_off", "install_update"].includes(value.operation)) return refuse("Unsupported Home Assistant operation.", "invalid_input");
  if (value.operation === "install_update" ? domain !== "update" : !(SWITCH_DOMAINS as readonly string[]).includes(domain)) return refuse("This entity does not support the selected Zoer action.", "invalid_input");
  if (value.operation === "install_update" && (typeof value.expectedVersion !== "string" || !value.expectedVersion || value.expectedVersion.length > 256)) return refuse("Choose a specific available update version.", "invalid_input");
  if (value.backup !== undefined && typeof value.backup !== "boolean") return refuse("Backup must be a boolean.", "invalid_input");
  return { entityId: value.entityId, operation: value.operation, ...(value.operation === "install_update" ? { expectedVersion: value.expectedVersion, backup: value.backup === true } : {}) };
}

export interface ChangeTarget { domain: string; service: string; name: string; features: number }

/**
 * The checks repeated right before every write (the host's `inspectChange`): the entity exists
 * and is available, Home Assistant exposes the service, and an update is still ready at exactly
 * the expected version with INSTALL (and BACKUP when a backup is requested).
 */
export function checkChange(input: Change, state: any, services: unknown): ChangeTarget {
  if (!state || state.entity_id !== input.entityId || ["unknown", "unavailable"].includes(state.state)) return refuse("The selected entity is unavailable.", "entity_unavailable");
  const domain = input.entityId.split(".")[0]!;
  const service = input.operation === "install_update" ? "install" : input.operation;
  if (!Array.isArray(services) || !services.some(d => d?.domain === domain && d.services?.[service])) return refuse("Home Assistant does not expose this action.", "service_unavailable");
  if (input.operation === "install_update") {
    const a = state.attributes ?? {};
    if (state.state !== "on" || a.in_progress || a.latest_version !== input.expectedVersion || !(Number(a.supported_features) & UPDATE_FEATURES.install)) return refuse("This update is no longer ready at the selected version. Refresh and review it again.", "update_not_ready");
    if (input.backup && !(Number(a.supported_features) & UPDATE_FEATURES.backup)) return refuse("This update does not support creating a backup through Home Assistant.", "backup_unsupported");
  }
  return { domain, service, name: String(state.attributes?.friendly_name ?? input.entityId), features: Number(state.attributes?.supported_features ?? 0) };
}

/** The service call body: the entity, plus `version` (SPECIFIC_VERSION) and `backup` for updates. */
export function serviceData(input: Change, target: ChangeTarget): Json {
  const data: Json = { entity_id: input.entityId };
  if (input.operation === "install_update") {
    if (target.features & UPDATE_FEATURES.specificVersion) data.version = input.expectedVersion;
    if (input.backup) data.backup = true;
  }
  return data;
}

/** The host's review text for one change. */
export function changeSummary(input: Change, name: string): string {
  if (input.operation === "install_update") return `Install ${input.expectedVersion} on ${name}. The device or Home Assistant may restart. ${input.backup ? "Request the integration's supported backup." : "No automatic backup is requested; keep a recovery backup before updating."}`;
  return `${input.operation === "turn_on" ? "Turn on" : "Turn off"} ${name} (${input.entityId}).`;
}

/** Message for a non-2xx answer from Home Assistant (the host transport's wording). */
export function statusMessage(status: number): string {
  if (status === 401 || status === 403) return "Home Assistant rejected access. Check the token and account permissions.";
  if (status >= 300 && status < 400) return "Home Assistant redirected this request. Enter its final address directly.";
  return `Home Assistant returned HTTP ${status}.`;
}

// ---- Workspace helpers ----

/** Whether the workspace offers an on/off control for this entity (state on or off, service exposed). */
export function switchOperation(entity: Entity, services: readonly string[]): SwitchOperation | null {
  const domain = entity.entityId.split(".")[0]!;
  if (!(SWITCH_DOMAINS as readonly string[]).includes(domain) || !["on", "off"].includes(entity.state)) return null;
  const operation: SwitchOperation = entity.state === "on" ? "turn_off" : "turn_on";
  return services.includes(`${domain}.${operation}`) ? operation : null;
}

/** An update entity that can be installed now (state on, INSTALL supported, not already installing). */
export function installable(entity: Entity): boolean {
  return entity.entityId.startsWith("update.") && entity.state === "on" && Boolean(Number(entity.attributes.supported_features) & UPDATE_FEATURES.install) && !entity.attributes.in_progress;
}
export const supportsBackup = (entity: Entity) => Boolean(Number(entity.attributes.supported_features) & UPDATE_FEATURES.backup);

/**
 * The Home Assistant frontend address as the endpoint origin Zoer stores (the host's
 * `normalizeHomeAssistantUrl`): HTTP(S), no credentials, query or fragment, no `/api`.
 */
export function homeAssistantOrigin(value: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 2048) throw new Error("Enter a Home Assistant address.");
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error("Enter a valid HTTP or HTTPS address."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || /%(?:2f|5c)/i.test(url.pathname)) {
    throw new Error("Use an HTTP(S) frontend address without credentials, query or fragment.");
  }
  const path = url.pathname.replace(/\/+$/, "");
  if (/\/api(?:\/|$)/.test(path)) throw new Error("Use the frontend address without /api.");
  return `${url.origin}${path}`;
}

export function validToken(value: string): string {
  const token = value.trim();
  if (!TOKEN_PATTERN.test(token)) throw new Error("Enter a valid Home Assistant long-lived access token.");
  return token;
}
