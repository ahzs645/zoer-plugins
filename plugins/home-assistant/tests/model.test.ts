import { describe, expect, test } from "bun:test";
import manifest from "../manifest.json";
import {
  ACCEPTED_MESSAGE, TOKEN_PATTERN, buildOverview, changeSummary, checkChange, homeAssistantOrigin, installable, sanitizeHomeAssistantStates, serviceData,
  switchOperation, validToken, validateHomeAssistantChange, type Change,
} from "../src/model";

const endpoint = { id: "ha_1", origin: "http://homeassistant.local:8123", label: "Home Assistant (homeassistant.local)", generation: "gen-1" };
const services = [{ domain: "light", services: { turn_on: {}, turn_off: {} } }, { domain: "update", services: { install: {} } }];
const update = (attributes: Record<string, unknown> = {}, state = "on") => ({ entity_id: "update.firmware", state, attributes: { latest_version: "2.0", installed_version: "1.0", supported_features: 11, ...attributes } });
const install = (extra: Partial<Change> = {}): Change => ({ entityId: "update.firmware", operation: "install_update", expectedVersion: "2.0", backup: false, ...extra });

describe("sanitizing entity states", () => {
  test("keeps the ID, state, last update and allowlisted scalar attributes only", () => {
    const [entity] = sanitizeHomeAssistantStates([{
      entity_id: "sensor.temperature", state: 20, last_updated: "2026-12-01T00:00:00Z",
      attributes: { friendly_name: "Temperature", unit_of_measurement: "°C", access_token: "not-public", latitude: 50, entity_picture: "/api/camera_proxy/x?token=y", device_class: { nested: true }, title: null },
    }]);
    expect(entity).toEqual({ entityId: "sensor.temperature", state: "20", lastUpdated: "2026-12-01T00:00:00Z", attributes: { friendly_name: "Temperature", unit_of_measurement: "°C", title: null } });
    expect(JSON.stringify(entity)).not.toContain("not-public");
  });
  test("skips malformed rows and refuses a non-list", () => {
    expect(sanitizeHomeAssistantStates([null, { state: "on" }, { entity_id: "light.desk", state: "off" }]).map(e => e.entityId)).toEqual(["light.desk"]);
    expect(sanitizeHomeAssistantStates([{ entity_id: "light.desk", state: "off" }])[0]).toMatchObject({ lastUpdated: "", attributes: {} });
    expect(() => sanitizeHomeAssistantStates({ message: "x" })).toThrow("Home Assistant returned an invalid entity inventory.");
  });
});

describe("the inspection overview", () => {
  const states = [
    { entity_id: "light.desk", state: "off", attributes: { friendly_name: "Desk" } },
    { entity_id: "sensor.porch", state: "unavailable", attributes: { friendly_name: "Porch" } },
    update(),
  ];
  test("has the host's shape: version, entities, updates, counts, integrations, services, limitations", () => {
    const overview = buildOverview({ config: { version: "2026.9.1", components: ["zha", "light", "hassio", 3] }, states, services, endpoint, now: new Date("2026-12-04T00:00:00Z") });
    expect(overview).toMatchObject({
      configured: true, endpointId: "ha_1", generation: "gen-1", url: "http://homeassistant.local:8123", version: "2026.9.1", checkedAt: "2026-12-04T00:00:00.000Z",
      entityCount: 3, unavailableCount: 1, integrations: ["zha", "hassio"], services: ["light.turn_on", "light.turn_off", "update.install"],
      matchedEntities: 3, truncated: false, workspace: "/#/plugin-workspace/home-assistant",
    });
    expect(overview.updates.map(e => e.entityId)).toEqual(["update.firmware"]);
    expect(overview.limitations).toContain("not a physical-device count");
  });
  test("filters by entity ID or name and caps the entity list (default 200)", () => {
    const many = Array.from({ length: 250 }, (_, index) => ({ entity_id: `sensor.s${index}`, state: "1", attributes: {} }));
    const capped = buildOverview({ config: { version: "1", components: [] }, states: many, services: [], endpoint });
    expect([capped.entities.length, capped.matchedEntities, capped.truncated]).toEqual([200, 250, true]);
    const wide = buildOverview({ config: { version: "1", components: [] }, states: many, services: [], endpoint, limit: 5000 });
    expect([wide.entities.length, wide.truncated]).toEqual([250, false]);
    const filtered = buildOverview({ config: { version: "1", components: [] }, states, services, endpoint, query: "DESK" });
    expect(filtered.entities.map(e => e.entityId)).toEqual(["light.desk"]);
    expect([filtered.matchedEntities, filtered.entityCount, filtered.updates.length]).toEqual([1, 3, 1]);
  });
  test("refuses an answer that is not Home Assistant", () => {
    expect(() => buildOverview({ config: { message: "API running." }, states, services, endpoint })).toThrow("The address did not identify itself as Home Assistant.");
  });
});

describe("change validation", () => {
  test("only lights, switches, input booleans and automations switch; only updates install", () => {
    expect(validateHomeAssistantChange({ entityId: "input_boolean.guest", operation: "turn_on" })).toEqual({ entityId: "input_boolean.guest", operation: "turn_on" });
    expect(() => validateHomeAssistantChange({ entityId: "lock.front", operation: "turn_on" })).toThrow("This entity does not support the selected Zoer action.");
    expect(() => validateHomeAssistantChange({ entityId: "light.desk", operation: "install_update", expectedVersion: "1" })).toThrow("This entity does not support");
    expect(() => validateHomeAssistantChange({ entityId: "update.core", operation: "turn_on" })).toThrow("This entity does not support");
    expect(() => validateHomeAssistantChange({ entityId: "light.desk", operation: "toggle" })).toThrow("Unsupported Home Assistant operation.");
    expect(() => validateHomeAssistantChange({ entityId: "Light.Desk", operation: "turn_on" })).toThrow("Choose an entity from the current Home Assistant connection.");
    expect(() => validateHomeAssistantChange({ entityId: "light.desk/../x", operation: "turn_on" })).toThrow("Choose an entity");
  });
  test("an install needs an exact version and a boolean backup", () => {
    expect(() => validateHomeAssistantChange({ entityId: "update.core", operation: "install_update" })).toThrow("Choose a specific available update version.");
    expect(() => validateHomeAssistantChange({ entityId: "update.core", operation: "install_update", expectedVersion: "x".repeat(257) })).toThrow("Choose a specific");
    expect(() => validateHomeAssistantChange({ entityId: "update.core", operation: "install_update", expectedVersion: "2", backup: "yes" })).toThrow("Backup must be a boolean.");
    expect(validateHomeAssistantChange({ entityId: "update.core", operation: "install_update", expectedVersion: "2" })).toEqual({ entityId: "update.core", operation: "install_update", expectedVersion: "2", backup: false });
  });
});

describe("checks before a write", () => {
  test("the entity must exist and be available, and its service must be exposed", () => {
    const desk: Change = { entityId: "light.desk", operation: "turn_on" };
    expect(checkChange(desk, { entity_id: "light.desk", state: "off", attributes: { friendly_name: "Desk" } }, services)).toEqual({ domain: "light", service: "turn_on", name: "Desk", features: 0 });
    for (const state of ["unavailable", "unknown"]) expect(() => checkChange(desk, { entity_id: "light.desk", state }, services)).toThrow("The selected entity is unavailable.");
    expect(() => checkChange(desk, { entity_id: "light.other", state: "off" }, services)).toThrow("The selected entity is unavailable.");
    expect(() => checkChange({ entityId: "switch.pump", operation: "turn_off" }, { entity_id: "switch.pump", state: "on" }, services)).toThrow("Home Assistant does not expose this action.");
    expect(() => checkChange(desk, { entity_id: "light.desk", state: "off" }, { light: {} })).toThrow("Home Assistant does not expose this action.");
  });
  test("an update must be on, idle, at exactly the expected version, with INSTALL", () => {
    expect(checkChange(install(), update(), services)).toMatchObject({ domain: "update", service: "install", features: 11 });
    expect(() => checkChange(install(), update({ latest_version: "3.0" }), services)).toThrow("This update is no longer ready at the selected version. Refresh and review it again.");
    expect(() => checkChange(install(), update({ in_progress: true }), services)).toThrow("no longer ready");
    expect(() => checkChange(install(), update({}, "off"), services)).toThrow("no longer ready");
    expect(() => checkChange(install(), update({ supported_features: 10 }), services)).toThrow("no longer ready");
  });
  test("a backup needs the BACKUP feature", () => {
    expect(() => checkChange(install({ backup: true }), update({ supported_features: 1 }), services)).toThrow("This update does not support creating a backup through Home Assistant.");
    expect(checkChange(install({ backup: false }), update({ supported_features: 1 }), services).features).toBe(1);
  });
  test("the service call sends the version only with SPECIFIC_VERSION and the backup only when asked", () => {
    expect(serviceData(install({ backup: true }), { domain: "update", service: "install", name: "x", features: 11 })).toEqual({ entity_id: "update.firmware", version: "2.0", backup: true });
    expect(serviceData(install(), { domain: "update", service: "install", name: "x", features: 1 })).toEqual({ entity_id: "update.firmware" });
    expect(serviceData({ entityId: "light.desk", operation: "turn_on" }, { domain: "light", service: "turn_on", name: "Desk", features: 0 })).toEqual({ entity_id: "light.desk" });
  });
  test("review summaries and the accepted message keep the host's wording", () => {
    expect(changeSummary({ entityId: "light.desk", operation: "turn_off" }, "Desk")).toBe("Turn off Desk (light.desk).");
    expect(changeSummary(install(), "Firmware")).toBe("Install 2.0 on Firmware. The device or Home Assistant may restart. No automatic backup is requested; keep a recovery backup before updating.");
    expect(changeSummary(install({ backup: true }), "Firmware")).toContain("Request the integration's supported backup.");
    expect(ACCEPTED_MESSAGE).toContain("acceptance does not mean an update has finished");
  });
});

describe("workspace rules", () => {
  test("controls appear only for on/off entities whose service is exposed", () => {
    const desk = { entityId: "light.desk", state: "on", lastUpdated: "", attributes: {} };
    expect(switchOperation(desk, ["light.turn_off"])).toBe("turn_off");
    expect(switchOperation(desk, ["light.turn_on"])).toBeNull();
    expect(switchOperation({ ...desk, state: "unavailable" }, ["light.turn_off", "light.turn_on"])).toBeNull();
    expect(switchOperation({ ...desk, entityId: "lock.front", state: "on" }, ["lock.turn_off"])).toBeNull();
    expect(installable({ entityId: "update.x", state: "on", lastUpdated: "", attributes: { supported_features: 1 } })).toBe(true);
    expect(installable({ entityId: "update.x", state: "on", lastUpdated: "", attributes: { supported_features: 8 } })).toBe(false);
  });
  test("addresses become endpoint origins; credentials, query and /api are refused", () => {
    expect(homeAssistantOrigin(" http://homeassistant.local:8123/ ")).toBe("http://homeassistant.local:8123");
    expect(homeAssistantOrigin("https://home.example.org")).toBe("https://home.example.org");
    for (const bad of ["file:///etc/passwd", "http://user:password@home.local", "http://home.local/api", "http://home.local/api/states", "http://home.local/?token=foo", "http://home.local/#x", "not a url"]) {
      expect(() => homeAssistantOrigin(bad)).toThrow();
    }
  });
  test("token rule matches the manifest keyPattern", () => {
    expect(manifest.integration.requiredEndpoints[0]!.keyPattern).toBe(TOKEN_PATTERN.source);
    expect(validToken("  abcdefghijklmnop.qrstu-vwxyz_0123  ")).toBe("abcdefghijklmnop.qrstu-vwxyz_0123");
    for (const bad of ["short", "has a space inside it ok", "x".repeat(4097)]) expect(() => validToken(bad)).toThrow("Enter a valid Home Assistant long-lived access token.");
  });
});
