#!/usr/bin/env bun
/**
 * Static conformance of each plugin's native UI against the host and its own manifest:
 *
 * - every bridge method the UI calls (`host.request("<method>", ...)`) is one the Zoer host
 *   serves: the list `@zoer/api-types` exports when the SDK ships it, otherwise the
 *   snapshot in scripts/conformance/host-bridge-methods.json (reported as a gap);
 * - every `action` / `action.request` names an action of the manifest, and `action`
 *   (which runs without an approval card) only names read or local_write actions;
 * - every `endpoints.*` alias is declared in `requiredEndpoints`.
 *
 * Calls must use string literals so this check can see them. Usage: bun run conformance [id...]
 */
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import * as apiTypes from "@zoer/api-types";
import { listPlugins, loadPlugin, repoRoot, type PluginInfo } from "./lib/plugins";

interface HostBridge { methods: Set<string>; prefixes: string[]; source: string }

export async function hostBridge(): Promise<HostBridge> {
  const shipped = apiTypes as unknown as { NATIVE_BRIDGE_METHODS?: readonly string[]; NATIVE_BRIDGE_METHOD_PREFIXES?: readonly string[] };
  if (Array.isArray(shipped.NATIVE_BRIDGE_METHODS)) {
    return { methods: new Set(shipped.NATIVE_BRIDGE_METHODS), prefixes: [...(shipped.NATIVE_BRIDGE_METHOD_PREFIXES ?? [])], source: "@zoer/api-types NATIVE_BRIDGE_METHODS" };
  }
  const snapshot = JSON.parse(await readFile(join(repoRoot, "scripts/conformance/host-bridge-methods.json"), "utf8")) as { methods: string[]; prefixes: string[]; zoerCommit: string };
  return { methods: new Set(snapshot.methods), prefixes: snapshot.prefixes, source: `snapshot scripts/conformance/host-bridge-methods.json (Zoer ${snapshot.zoerCommit}; the SDK does not export the host's bridge list yet)` };
}

async function sources(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter(entry => entry.isFile() && /\.(tsx?|jsx?)$/.test(entry.name)).map(entry => join(entry.parentPath, entry.name));
}

/** `request("method", { ...first object literal... })` calls in a source file. */
function bridgeCalls(code: string) {
  const calls: Array<{ method: string; body: string; index: number }> = [];
  const pattern = /\brequest\(\s*(["'`])([^"'`]*)\1\s*(?:,\s*(\{[^]*?\}))?\s*\)/g;
  for (const match of code.matchAll(pattern)) calls.push({ method: match[2]!, body: match[3] ?? "", index: match.index ?? 0 });
  return calls;
}

export async function checkConformance(plugin: PluginInfo, bridge?: HostBridge): Promise<string[]> {
  const host = bridge ?? await hostBridge();
  const problems: string[] = [];
  const actions = new Map((plugin.manifest.integration?.actions ?? []).map(action => [action.id, action]));
  const aliases = new Set((plugin.manifest.integration?.requiredEndpoints ?? []).map(entry => entry.alias));
  for (const file of await sources(join(plugin.dir, "src/native"))) {
    const code = await readFile(file, "utf8");
    const at = (index: number) => `${relative(repoRoot, file)}:${code.slice(0, index).split("\n").length}`;
    for (const call of bridgeCalls(code)) {
      if (!host.methods.has(call.method) && !host.prefixes.some(prefix => call.method.startsWith(prefix))) problems.push(`${at(call.index)}: bridge method ${call.method} is not served by the Zoer host`);
      if (call.method === "action" || call.method === "action.request") {
        const id = /\bactionId:\s*(["'])([^"']+)\1/.exec(call.body)?.[2];
        if (!id) { problems.push(`${at(call.index)}: ${call.method} must name its actionId as a string literal`); continue; }
        const action = actions.get(id);
        if (!action) problems.push(`${at(call.index)}: action ${id} is not in the manifest`);
        else if (call.method === "action" && !["read", "local_write"].includes(action.effect)) problems.push(`${at(call.index)}: action ${id} is ${action.effect}; use action.request so the host asks for approval`);
      }
      if (call.method.startsWith("endpoints.")) {
        const alias = /\balias:\s*(["'])([^"']+)\1/.exec(call.body)?.[2];
        if (alias && !aliases.has(alias)) problems.push(`${at(call.index)}: endpoint alias ${alias} is not in requiredEndpoints`);
        if (call.method === "endpoints.add" && !alias) problems.push(`${at(call.index)}: endpoints.add must name its alias as a string literal`);
      }
    }
  }
  return problems;
}

if (import.meta.main) {
  const ids = process.argv.slice(2);
  const plugins = ids.length ? await Promise.all(ids.map(loadPlugin)) : await listPlugins();
  const bridge = await hostBridge();
  console.log(`Host bridge methods from ${bridge.source}.`);
  let failed = false;
  for (const plugin of plugins) {
    const problems = await checkConformance(plugin, bridge);
    for (const problem of problems) console.error(`error: ${problem}`);
    failed ||= problems.length > 0;
    console.log(`${plugin.id}: ${problems.length ? `${problems.length} problem(s)` : "ok"}`);
  }
  if (failed) process.exit(1);
}
