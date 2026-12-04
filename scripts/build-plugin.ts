/**
 * Builds one plugin's installable package tree into plugins/<id>/dist/package
 * (conventions in scripts/lib/plugins.ts). The same builder serves every plugin,
 * so workers, native bundles and their checks never drift between plugins.
 */
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { NATIVE_WORKSPACE_SHARED_MODULES } from "@zoer/api-types";
import { init, parse } from "es-module-lexer";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";
import { isolatedHandlers, repoRoot, workerSource, type PluginInfo } from "./lib/plugins";

const SHARED: readonly string[] = NATIVE_WORKSPACE_SHARED_MODULES;

/** Zoer's class for a packaged workspace's CSS scope (frontend/src/plugins/native-scope.ts). */
export const nativeScopeClass = (pluginId: string) => `zoer-native-${pluginId}`;

/** Fails when built code would leak the build machine's paths. */
function assertNoLocalPaths(code: string, label: string) {
  for (const marker of [repoRoot, "/Users/", "/home/runner/", "C:\\Users\\"]) {
    if (code.includes(marker)) throw new Error(`${label} contains a local path (${marker}).`);
  }
}

async function buildWorkers(plugin: PluginInfo, output: string) {
  const handlers = isolatedHandlers(plugin);
  if (!handlers.length) return [];
  const entrypoints = handlers.map(handler => {
    const source = workerSource(plugin, handler);
    if (!existsSync(source)) throw new Error(`${plugin.id}: ${handler} needs its source ${relative(repoRoot, source)}`);
    return source;
  });
  // One self-contained file per handler; the SDK (runWorker) is bundled in.
  const result = await Bun.build({ entrypoints, outdir: join(output, "worker"), target: "bun", format: "esm", naming: "[name].js", minify: false, sourcemap: "none" });
  if (!result.success) throw new AggregateError(result.logs, `${plugin.id}: worker build failed`);
  for (const artifact of result.outputs) assertNoLocalPaths(await artifact.text(), `${plugin.id} ${relative(output, artifact.path)}`);
  return handlers;
}

async function buildNativeModule(plugin: PluginInfo, entry: string) {
  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "esm",
    minify: true,
    splitting: false,
    sourcemap: "none",
    external: [...SHARED],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!result.success) throw new AggregateError(result.logs, `${plugin.id}: native build failed`);
  const chunks = result.outputs.filter(item => item.kind === "entry-point");
  if (chunks.length !== 1 || result.outputs.some(item => item.kind === "chunk")) throw new Error(`${plugin.id}: the native module must build to a single file.`);
  const js = await chunks[0]!.text();
  // The checks Zoer runs before serving the module (backend plugin-native-workspace.ts).
  await init;
  const [imports] = parse(js);
  const dynamic = imports.filter(item => item.d >= 0);
  if (dynamic.length) throw new Error(`${plugin.id}: native module must not use dynamic import() (${dynamic.length} found).`);
  const unexpected = [...new Set(imports.filter(item => item.d === -1).map(item => item.n ?? "<computed>").filter(name => !SHARED.includes(name)))];
  if (unexpected.length) throw new Error(`${plugin.id}: native module imports modules Zoer does not share: ${unexpected.join(", ")}`);
  assertNoLocalPaths(js, `${plugin.id} native module`);
  return js;
}

async function buildNativeStyle(plugin: PluginInfo, styleSource: string | null) {
  const nativeDir = join(plugin.dir, "src/native");
  const own = styleSource ? await readFile(styleSource, "utf8") : "";
  // Utilities only: the Zoer page already provides preflight and control styles.
  const entry = [
    `@import "tailwindcss/theme.css" layer(theme);`,
    `@import "tailwindcss/utilities.css" layer(utilities) source(none);`,
    await readFile(join(repoRoot, "scripts/native/zoer-theme.css"), "utf8"),
    `@source "./";`,
    own,
  ].join("\n");
  const processed = await postcss([tailwindcss({ base: nativeDir, optimize: { minify: true } })]).process(entry, { from: join(nativeDir, "__entry.css") });
  const tree = postcss.parse(processed.css);
  // @property must stay global; everything else is scoped so the package cannot restyle Zoer.
  const globals: string[] = [];
  tree.walkAtRules("property", rule => { globals.push(rule.toString()); rule.remove(); });
  tree.walkRules(rule => { rule.selector = rule.selector.replace(/:root|:host|\bhtml\b|\bbody\b/g, ":scope"); });
  const css = `${globals.join("\n")}\n@scope (.${nativeScopeClass(plugin.id)}) {\n${tree.toString()}\n}\n`;
  assertNoLocalPaths(css, `${plugin.id} native style`);
  return css;
}

export async function buildPlugin(plugin: PluginInfo) {
  const output = plugin.packageDir;
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  await cp(join(plugin.dir, "manifest.json"), join(output, "manifest.json"));
  if (existsSync(join(plugin.dir, "package"))) await cp(join(plugin.dir, "package"), output, { recursive: true });
  const workers = await buildWorkers(plugin, output);

  const native = plugin.manifest.integration?.workspace?.native;
  const nativeEntry = join(plugin.dir, "src/native/index.tsx");
  if (native && !existsSync(nativeEntry)) throw new Error(`${plugin.id}: workspace.native needs src/native/index.tsx`);
  if (!native && existsSync(nativeEntry)) throw new Error(`${plugin.id}: src/native/index.tsx exists but the manifest declares no workspace.native`);
  let nativeBytes = 0;
  if (native) {
    const js = await buildNativeModule(plugin, nativeEntry);
    await mkdir(dirname(join(output, native.module)), { recursive: true });
    await writeFile(join(output, native.module), js);
    nativeBytes = js.length;
    const styleSource = join(plugin.dir, "src/native/style.css");
    if (native.style) {
      const css = await buildNativeStyle(plugin, existsSync(styleSource) ? styleSource : null);
      await writeFile(join(output, native.style), css);
      nativeBytes += css.length;
    } else if (existsSync(styleSource)) throw new Error(`${plugin.id}: src/native/style.css exists but workspace.native declares no style`);
  }
  return { output, workers, nativeBytes };
}
