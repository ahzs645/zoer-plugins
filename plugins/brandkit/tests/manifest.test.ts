import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validatePluginPackageManifest } from "@zoer/plugin-contracts/plugin-manifest-validation";
import { CHAT_REFERENCE_RECORD_LIMITS } from "@zoer/api-types";
import manifest from "../manifest.json";
import pkg from "../package.json";
import { MAX_PACK_BYTES, MAX_REFERENCE_FILES } from "../src/model";
import { checkPin } from "../scripts/sync-brandkit";

describe("brandkit manifest", () => {
  test("the host's package validator accepts it", () => {
    expect(validatePluginPackageManifest(manifest)).toMatchObject({ valid: true });
    expect(manifest.version).toBe(pkg.version);
  });
  test("keeps one library per person and offers brand records as @brandkit references", () => {
    expect(manifest.integration.catalogScope).toBe("user");
    expect(manifest.integration.permissions).toEqual(["workspace:catalog", "workspace:native"]);
    const [reference] = manifest.integration.chatReferences;
    expect(reference).toMatchObject({ prefix: "brandkit", aliases: ["brandkits"], label: "Brandkits", recordKind: "brand", skill: "skills/zoer-brandkits.md" });
    expect(existsSync(join(import.meta.dir, "../package", reference!.skill))).toBe(true);
    expect(readFileSync(join(import.meta.dir, "../package", reference!.skill)).length).toBeLessThan(32 * 1024);
  });
  test("actions: reads never write, writes are local, only the GitHub snapshot reaches the network", () => {
    const actions = Object.fromEntries(manifest.integration.actions.map(action => [action.id, action]));
    expect(Object.keys(actions)).toEqual(["brands.preview", "brands.fetch-github", "brands.import"]);
    expect(actions["brands.preview"]!.effect).toBe("read");
    expect(actions["brands.import"]!.effect).toBe("local_write");
    expect(actions["brands.fetch-github"]!.effect).toBe("local_write");
    expect(actions["brands.fetch-github"]!.requiredCapabilities).toEqual(["network-egress"]);
    expect(actions["brands.fetch-github"]!.resourceLimits).toMatchObject({ maxNetworkRequests: 3, maxNetworkResponseBytes: MAX_PACK_BYTES });
    expect(actions["brands.preview"]!.requiredCapabilities).toEqual([]);
    expect(actions["brands.import"]!.requiredCapabilities).toEqual([]);
    expect(manifest.integration.networkAllowlist).toEqual(["api.github.com", "codeload.github.com"]);
    // Writes of one import (base64) must fit Zoer's 64 MiB output ceiling.
    expect(actions["brands.import"]!.resourceLimits.maxOutputBytes).toBe(64 * 1024 * 1024);
  });
  test("plugin limits follow the host's chat reference limits", () => {
    expect(MAX_REFERENCE_FILES).toBe(CHAT_REFERENCE_RECORD_LIMITS.files);
  });
});

test("the vendored brandkit host API matches its upstream pin byte for byte", () => {
  expect(checkPin()).toMatch(/^[a-f0-9]{40}$/);
});
