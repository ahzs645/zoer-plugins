#!/usr/bin/env bun
/**
 * What CI runs after install/typecheck/test, for every plugin (or the ids given):
 * SDK source check, build, manifest validation and package conformance with the
 * SDK's `zoer-plugin test` (the host's validator), the native bridge conformance
 * check, an unsigned release (zip + zoer-plugin.json) and the hygiene scan of
 * everything that would ship. Usage: bun run check [id...]
 */
import { relative } from "node:path";
import { buildPlugin } from "./build-plugin";
import { checkConformance, hostBridge } from "./conformance";
import { listPlugins, loadPlugin, packageCheckCommand, repoRoot, runCli } from "./lib/plugins";
import { checkSdkSource } from "./sdk-source";

const ids = process.argv.slice(2);
const plugins = ids.length ? await Promise.all(ids.map(loadPlugin)) : await listPlugins();
const sdkProblems = await checkSdkSource();
for (const problem of sdkProblems) console.error(`error: ${problem}`);
if (sdkProblems.length) process.exit(1);

const bridge = await hostBridge();
console.log(`Host bridge methods from ${bridge.source}.`);
const failures: string[] = [];
for (const plugin of plugins) {
  try {
    if (plugin.packageJson.version !== plugin.manifest.version) throw new Error(`package.json version ${plugin.packageJson.version} differs from manifest version ${plugin.manifest.version}`);
    const built = await buildPlugin(plugin);
    const packageDir = relative(repoRoot, built.output);
    await runCli([packageCheckCommand(plugin), packageDir], { quiet: true });
    const problems = await checkConformance(plugin, bridge);
    if (problems.length) throw new Error(problems.join("\n"));
    // Unsigned here; release.yml signs when the signing secrets are set.
    const result = JSON.parse((await runCli(["release", packageDir, "--output", relative(repoRoot, plugin.releaseDir)], { quiet: true })).trim().split("\n").at(-1)!);
    console.log(`ok   ${plugin.id} ${plugin.manifest.version}  ${relative(repoRoot, plugin.releaseDir)}/${result.package}  digest ${result.digestSha256.slice(0, 12)}`);
  } catch (error) {
    failures.push(plugin.id);
    console.error(`FAIL ${plugin.id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
const hygiene = Bun.spawn(["bun", "scripts/hygiene.ts", ...plugins.map(plugin => relative(repoRoot, plugin.packageDir))], { cwd: repoRoot, stdout: "inherit", stderr: "inherit" });
if (await hygiene.exited !== 0) failures.push("hygiene");
if (failures.length) { console.error(`Check failed: ${failures.join(", ")}`); process.exit(1); }
