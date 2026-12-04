#!/usr/bin/env bun
/**
 * One entry point for every plugin:  bun run plugin <id> <command> [options]
 *
 *   build       build plugins/<id>/dist/package
 *   typecheck   tsgo for this plugin
 *   test        unit tests (Bun, plus Python suites listed in package.json "zoer.pythonTests")
 *   validate    build, then validate the manifest with @zoer/plugin-contracts (the host's validator)
 *   conformance build, then `zoer-plugin test` and the native bridge/action conformance check
 *   pack        build, then a deterministic zip at dist/<id>-<version>.zip
 *   digest      build, then print the package tree digest
 *   sign        build, then sign the digest: --key <pem> --key-id <id>
 *   release     build, then dist/release/<id>-<version>.zip + zoer-plugin.json
 *               (signed with --key/--key-id or ZOER_PLUGIN_SIGNING_KEY/ZOER_PLUGIN_KEY_ID)
 *   dev         push a development build to a Zoer server: --zoer <url> (or ZOER_URL), ZOER_TOKEN,
 *               --enable, --no-watch; rebuilds and pushes again on changes under the plugin
 *
 *   bun run plugin list        ids and versions
 *   bun run plugin new <id>    scaffold a plugin that follows the repository conventions
 *   bun run plugin pair <link> print ZOER_URL / ZOER_TOKEN exports for dev from a pairing link
 */
import { join, relative } from "node:path";
import { buildPlugin } from "./build-plugin";
import { checkConformance } from "./conformance";
import { listPlugins, loadPlugin, packageCheckCommand, repoRoot, runCli, type PluginInfo } from "./lib/plugins";
import { runPythonTests } from "./python-tests";
import { scaffoldPlugin } from "./lib/scaffold";

function usage(): never {
  console.error("Usage: bun run plugin <id> <build|typecheck|test|validate|conformance|pack|digest|sign|release|dev> [options]\n       bun run plugin list | new <id> | pair <link>");
  process.exit(2);
}

async function run(command: string[], cwd = repoRoot) {
  const code = await Bun.spawn(command, { cwd, stdout: "inherit", stderr: "inherit" }).exited;
  if (code !== 0) process.exit(code);
}

async function build(plugin: PluginInfo) {
  const result = await buildPlugin(plugin);
  const native = result.nativeBytes ? `, native ${(result.nativeBytes / 1024).toFixed(0)} KiB` : "";
  console.log(`Built ${plugin.id} ${plugin.manifest.version}: ${relative(repoRoot, result.output)} (${result.workers.length} worker${result.workers.length === 1 ? "" : "s"}${native})`);
  return result;
}

const [first, second, ...rest] = process.argv.slice(2);
if (!first) usage();

if (first === "list") {
  for (const plugin of await listPlugins()) console.log(`${plugin.id}\t${plugin.manifest.version}`);
  process.exit(0);
}
if (first === "pair") {
  // Prints ZOER_URL/ZOER_TOKEN exports for `dev` from a Zoer pairing link.
  if (!second) usage();
  await runCli(["pair", second]);
  process.exit(0);
}
if (first === "new") {
  if (!second) usage();
  await scaffoldPlugin(second);
  process.exit(0);
}
if (!second) usage();
const plugin = await loadPlugin(first);
const packageDir = relative(repoRoot, plugin.packageDir);

switch (second) {
  case "build":
    await build(plugin);
    break;
  case "typecheck":
    await run(["bun", "x", "tsgo", "--noEmit", "-p", relative(repoRoot, plugin.dir)]);
    break;
  case "test": {
    await run(["bun", "test", relative(repoRoot, plugin.dir)]);
    await runPythonTests([plugin]);
    break;
  }
  case "validate":
    await build(plugin);
    await runCli(["validate", packageDir]);
    break;
  case "conformance": {
    await build(plugin);
    await runCli([packageCheckCommand(plugin), packageDir]);
    const problems = await checkConformance(plugin);
    for (const problem of problems) console.error(`error: ${problem}`);
    if (problems.length) process.exit(1);
    console.log(`${plugin.id}: bridge and action conformance passed.`);
    break;
  }
  case "pack":
    await build(plugin);
    await runCli(["pack", packageDir, "--output", join(relative(repoRoot, plugin.dir), "dist", `${plugin.id}-${plugin.manifest.version}.zip`)]);
    break;
  case "digest":
  case "sign":
    await build(plugin);
    await runCli([second, packageDir, ...rest]);
    break;
  case "release":
    await build(plugin);
    await runCli(["release", packageDir, "--output", relative(repoRoot, plugin.releaseDir), ...rest]);
    break;
  case "dev": {
    const watch = !rest.includes("--no-watch");
    const options = rest.filter(arg => arg !== "--no-watch");
    // The CLI rebuilds with this command before every push.
    await runCli(["dev", packageDir, "--build", `bun scripts/plugin.ts ${plugin.id} build`, ...(watch ? ["--watch", relative(repoRoot, plugin.dir)] : []), ...options]);
    break;
  }
  default:
    usage();
}
