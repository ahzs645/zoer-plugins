import { describe, expect, test } from "bun:test";
import { validatePluginPackageManifest } from "@zoer/plugin-contracts/plugin-manifest-validation";
import manifest from "../manifest.json";

// The entry Zoer documents for this plugin (docs/plugin-endpoints.md, "Worked example: Meeting transcription").
const DOCUMENTED_ENDPOINT = {
  alias: "workspace",
  purpose: "Read a Societyer workspace's transcription queue, change its processing defaults and cancel jobs.",
  multiple: true,
  maxEndpoints: 20,
  hostPattern: "*.*.workers.dev",
  pathPrefix: "/",
  keyScheme: "bearer",
  keyPattern: "^[a-f0-9]{64}$",
  maxBodyBytes: 8192,
  probe: { path: "meeting-transcription", method: "POST", body: { operation: "status", data: {} }, expect: { protocol: 1 }, identityField: "connection.id" },
  routes: [{ path: "meeting-transcription", methods: ["POST"], effect: "external_write", bodyOperation: { field: "operation", effects: { status: "read", settings: "external_write", cancel: "external_write" } } }],
};

describe("meeting-transcription manifest", () => {
  test("the host's package validator accepts it", () => {
    expect(validatePluginPackageManifest(manifest)).toMatchObject({ valid: true });
  });
  test("declares exactly the documented endpoint entry", () => {
    expect(manifest.integration.requiredEndpoints).toEqual([DOCUMENTED_ENDPOINT]);
  });
  test("each action's effect matches the broker operation it may send", () => {
    const effects = Object.fromEntries(manifest.integration.actions.map(action => [action.id, action.effect]));
    expect(effects).toEqual({ "transcription.status": "read", "transcription.settings": "external_write", "transcription.cancel": "external_write" });
    for (const action of manifest.integration.actions) {
      expect(action.requiredCapabilities).toEqual(["network-egress"]);
      expect(action.approval).toBe(action.effect === "read" ? "never" : "always");
    }
  });
});
