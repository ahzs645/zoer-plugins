#!/usr/bin/env bun
/**
 * Runs each plugin's Python suites (package.json "zoer": { "pythonTests": ["<dir>"] })
 * with the standard library's unittest runner: no third-party packages, so the
 * suites stay cheap in CI. Usage: bun scripts/python-tests.ts [plugin-id...]
 */
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { listPlugins, loadPlugin, repoRoot, type PluginInfo } from "./lib/plugins";

export async function runPythonTests(plugins: PluginInfo[]) {
  for (const plugin of plugins) {
    for (const dir of plugin.packageJson.zoer?.pythonTests ?? []) {
      const path = join(plugin.dir, dir);
      if (!existsSync(path)) throw new Error(`${plugin.id}: pythonTests directory ${dir} does not exist`);
      console.log(`python3 -m unittest: ${relative(repoRoot, path)}`);
      const child = Bun.spawn(["python3", "-m", "unittest", "discover", "-s", path, "-t", path, "-p", "test_*.py"], {
        cwd: repoRoot, stdout: "inherit", stderr: "inherit",
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      });
      if (await child.exited !== 0) throw new Error(`${plugin.id}: Python tests in ${dir} failed`);
    }
  }
}

if (import.meta.main) {
  const ids = process.argv.slice(2);
  await runPythonTests(ids.length ? await Promise.all(ids.map(loadPlugin)) : await listPlugins());
}
