import { describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { validatePluginPackageManifest } from "@zoer/plugin-contracts/plugin-manifest-validation";
import manifest from "../manifest.json";

describe("hugging-face declarative ai-provider", () => {
  test("the host's package validator accepts the manifest", () => {
    expect(validatePluginPackageManifest(manifest)).toMatchObject({ valid: true });
  });

  test("ships no code: no entrypoint, no workers, no sources", async () => {
    expect("entrypoint" in manifest).toBe(false);
    expect(manifest.type).toBe("ai-provider");
    expect((await readdir(new URL("..", import.meta.url))).filter(name => ["src", "worker", "index.ts", "package"].includes(name))).toEqual([]);
  });

  test("the CLI stays terminal-only and installs without a token", () => {
    expect(manifest.aiProvider.chatRuntime).toBe(false);
    expect(manifest.aiProvider.installCommand).not.toMatch(/HF_TOKEN|hf_[A-Za-z0-9]/);
  });
});
