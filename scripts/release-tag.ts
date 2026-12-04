#!/usr/bin/env bun
/**
 * Resolves a release tag `<plugin-id>-v<version>` to its plugin and checks that the
 * manifest and package.json carry that version. Prints `id=<id>` and `version=<version>`
 * lines (for $GITHUB_OUTPUT). Usage: bun scripts/release-tag.ts <tag>
 */
import { loadPlugin } from "./lib/plugins";

const tag = process.argv[2] ?? "";
const match = /^([a-z][a-z0-9._-]{0,127})-v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(tag);
if (!match) { console.error(`error: ${tag} is not <plugin-id>-v<semver>`); process.exit(1); }
const [, id, version] = match as unknown as [string, string, string];
if (id === "sdk") { console.error("error: sdk-v* tags are SDK tarball releases, not plugins"); process.exit(1); }
const plugin = await loadPlugin(id);
const problems = [
  plugin.manifest.version !== version && `plugins/${id}/manifest.json is version ${plugin.manifest.version}`,
  plugin.packageJson.version !== version && `plugins/${id}/package.json is version ${plugin.packageJson.version}`,
].filter(Boolean);
if (problems.length) { console.error(`error: tag ${tag} does not match: ${problems.join("; ")}`); process.exit(1); }
console.log(`id=${id}\nversion=${version}`);
