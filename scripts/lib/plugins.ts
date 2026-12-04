/**
 * Plugin discovery. A plugin is a directory `plugins/<id>/` with `manifest.json`
 * (whose `id` equals the directory name) and `package.json`. Conventions the
 * builder follows (see AGENTS.md):
 *
 *   manifest.json             copied to the package root
 *   src/workers/<name>.ts     -> worker/<name>.js for each isolated-process handler
 *   src/native/index.tsx      -> native/index.js when the manifest declares workspace.native
 *   src/native/style.css      -> native/style.css (Tailwind utilities, scoped to the plugin)
 *   package/**                copied verbatim (static files, computer bundles)
 *
 * Optional `package.json` field `zoer`:
 *   { "pythonTests": ["processor"] }   directories run with `python3 -m unittest discover`
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export const repoRoot = resolve(import.meta.dir, "../..");

export interface PluginManifest {
  id: string;
  version: string;
  type: string;
  integration?: {
    actions?: Array<{ id: string; effect: string; execution: { kind: string; handler: string } }>;
    workspace?: { native?: { module: string; style?: string } };
    requiredEndpoints?: Array<{ alias: string }>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface PluginInfo {
  id: string;
  dir: string;
  manifest: PluginManifest;
  packageJson: { name: string; version?: string; zoer?: { pythonTests?: string[] } };
  /** Built package tree (input to validate/pack/release). */
  packageDir: string;
  /** `zoer-plugin release` output: `<id>-<version>.zip` + `zoer-plugin.json`. */
  releaseDir: string;
}

export async function loadPlugin(id: string): Promise<PluginInfo> {
  const dir = join(repoRoot, "plugins", id);
  if (!/^[a-z][a-z0-9._-]{0,127}$/.test(id) || !existsSync(join(dir, "manifest.json"))) throw new Error(`No plugin ${id} (expected plugins/${id}/manifest.json).`);
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as PluginManifest;
  if (manifest.id !== id) throw new Error(`plugins/${id}/manifest.json has id ${manifest.id}; the directory must be named after the plugin id.`);
  const packageJson = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as PluginInfo["packageJson"];
  return { id, dir, manifest, packageJson, packageDir: join(dir, "dist/package"), releaseDir: join(dir, "dist/release") };
}

export async function listPlugins(): Promise<PluginInfo[]> {
  const entries = await readdir(join(repoRoot, "plugins"), { withFileTypes: true });
  const ids = entries.filter(entry => entry.isDirectory() && existsSync(join(repoRoot, "plugins", entry.name, "manifest.json"))).map(entry => entry.name).sort();
  return Promise.all(ids.map(loadPlugin));
}

/** Worker handler `worker/<name>.js` -> its TypeScript source. */
export function workerSource(plugin: PluginInfo, handler: string) {
  const match = /^worker\/([A-Za-z0-9_-]+)\.js$/.exec(handler);
  if (!match) throw new Error(`${plugin.id}: isolated-process handler ${handler} must be worker/<name>.js`);
  return join(plugin.dir, "src/workers", `${match[1]}.ts`);
}

export function isolatedHandlers(plugin: PluginInfo) {
  return [...new Set((plugin.manifest.integration?.actions ?? []).filter(action => action.execution.kind === "isolated-process").map(action => action.execution.handler))];
}

/** Path of the zoer-plugin CLI from the installed `@zoer/plugin-cli` package. */
export async function pluginCliPath() {
  const dir = join(repoRoot, "node_modules/@zoer/plugin-cli");
  const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { bin?: Record<string, string> };
  const bin = pkg.bin?.["zoer-plugin"];
  if (!bin) throw new Error("@zoer/plugin-cli does not declare the zoer-plugin bin. Run bun install.");
  return join(dir, bin);
}

export async function runCli(args: string[], options: { cwd?: string; quiet?: boolean } = {}) {
  const child = Bun.spawn(["bun", await pluginCliPath(), ...args], { cwd: options.cwd ?? repoRoot, stdout: options.quiet ? "pipe" : "inherit", stderr: "inherit" });
  const stdout = options.quiet ? await new Response(child.stdout as ReadableStream).text() : "";
  const code = await child.exited;
  if (code !== 0) throw new Error(`zoer-plugin ${args[0]} failed (exit ${code})${stdout ? `\n${stdout}` : ""}`);
  return stdout;
}

/**
 * `zoer-plugin test` (validation plus "every isolated handler exists") for integration
 * packages. SDK 0.1.0's `test` reads `manifest.integration.actions` unguarded and crashes on
 * declarative ai-provider packages, which have no actions, so those get `validate`.
 */
export const packageCheckCommand = (plugin: PluginInfo) => plugin.manifest.integration ? "test" : "validate";
