import { describe, expect, test } from "bun:test";
import { validatePluginPackageManifest } from "@zoer/plugin-contracts/plugin-manifest-validation";
import { endpointRouteMatches, isSafeKeyPattern, matchEndpointRequest } from "@zoer/plugin-contracts/manifest-extensions/endpoints";
import type { EndpointRequirement } from "@zoer/api-types";
import manifest from "../manifest.json";
import packageJson from "../package.json";

const endpoint = manifest.integration.requiredEndpoints[0] as EndpointRequirement;

describe("home-assistant manifest", () => {
  test("the host's package validator accepts it", () => {
    expect(validatePluginPackageManifest(manifest)).toMatchObject({ valid: true });
    expect(packageJson.version).toBe(manifest.version);
  });

  test("declares exactly alias home on the local network, as the home-assistant.endpoint migration expects", () => {
    expect(manifest.integration.requiredEndpoints).toHaveLength(1);
    expect(endpoint).toMatchObject({ alias: "home", pathPrefix: "/api/", keyScheme: "bearer", localNetwork: true, probe: { path: "config", statusFields: ["version"] } });
    expect(endpoint.multiple).toBeUndefined();
    expect(endpoint.keyHeader).toBeUndefined();
    expect(endpoint.routes).toEqual([
      { path: "config", methods: ["GET"], effect: "read" },
      { path: "states", methods: ["GET"], effect: "read" },
      { path: "states/{name}", methods: ["GET"], effect: "read" },
      { path: "services", methods: ["GET"], effect: "read" },
      { path: "services/{slug}/{slug}", methods: ["POST"], effect: "external_write" },
    ]);
    expect(manifest.integration.networkAllowlist).toEqual([]);
  });

  test("the key pattern accepts long-lived tokens (JWTs) and the migration's token range", () => {
    expect(isSafeKeyPattern(endpoint.keyPattern)).toBe(true);
    const pattern = new RegExp(endpoint.keyPattern);
    expect(pattern.test("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJ4In0.c2lnbmF0dXJl")).toBe(true);
    expect(pattern.test("x".repeat(16))).toBe(true);
    expect(pattern.test("x".repeat(4096))).toBe(true);
    for (const bad of ["x".repeat(15), "x".repeat(4097), "has space inside token"]) expect(pattern.test(bad)).toBe(false);
  });

  test("routes match the requests the worker sends and nothing wider", () => {
    expect(endpointRouteMatches("states/{name}", "states/light.kitchen")).toBe(true);
    expect(endpointRouteMatches("states/{name}", "states/input_boolean.guest_mode")).toBe(true);
    expect(endpointRouteMatches("states/{name}", "states/..")).toBe(false);
    expect(endpointRouteMatches("services/{slug}/{slug}", "services/input_boolean/turn_on")).toBe(true);
    expect(matchEndpointRequest(endpoint, "/api/services/update/install", "POST")).toMatchObject({ ok: true, route: { effect: "external_write" } });
    expect(matchEndpointRequest(endpoint, "/api/services/update/install", "GET")).toMatchObject({ ok: false, reason: "method" });
    expect(matchEndpointRequest(endpoint, "/api/states/light.desk", "POST")).toMatchObject({ ok: false, reason: "method" });
    expect(matchEndpointRequest(endpoint, "/api/template", "POST")).toMatchObject({ ok: false, reason: "route" });
    expect(matchEndpointRequest(endpoint, "/auth/token", "POST")).toMatchObject({ ok: false, reason: "outside-prefix" });
  });

  test("actions: one read without approval, two external writes that always need approval", () => {
    const actions = manifest.integration.actions;
    expect(Object.fromEntries(actions.map(action => [action.id, [action.effect, action.approval]]))).toEqual({
      "home.inspect": ["read", "never"], "home.switch": ["external_write", "always"], "home.update.install": ["external_write", "always"],
    });
    for (const action of actions) {
      expect(action.requiredCapabilities).toEqual(["network-egress"]);
      expect(action.execution).toEqual({ kind: "isolated-process", handler: "worker/home.js" });
      expect(action.resourceLimits.maxNetworkRequests).toBe(3);
      expect(action.idempotent).toBe(action.effect === "read");
    }
  });
});
