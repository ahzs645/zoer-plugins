#!/usr/bin/env bun
/**
 * Where the Zoer SDK packages come from. The root package.json `overrides` block is the
 * single place that decides it: every `@zoer/*` dependency (direct in a plugin, or
 * transitive inside the SDK itself) resolves through it, never through a registry.
 *
 *   bun run sdk check                 every @zoer/* dependency is overridden and its source exists
 *   bun run sdk use vendor            overrides -> file:vendor/sdk/<tarball> (packed from a Zoer checkout)
 *   bun run sdk use release [version] overrides -> https://github.com/<repo>/releases/download/sdk-v<version>/<tarball>
 *   bun run sdk vendor <zoer>/sdk     pack the SDK packages of a Zoer checkout into vendor/sdk
 *
 * `use` rewrites package.json and runs `bun install` so bun.lock records the new
 * integrity hashes; commit both files together.
 */
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const SDK_PACKAGES = ["@zoer/api-types", "@zoer/plugin-contracts", "@zoer/plugin-sdk", "@zoer/plugin-cli", "@zoer/plugin-ui"] as const;
export const RELEASE_REPOSITORY = "ahzs645/zoer-plugins";
const root = resolve(import.meta.dir, "..");
const vendorDir = join(root, "vendor/sdk");

/** `@zoer/plugin-sdk` + `0.1.0` -> `zoer-plugin-sdk-0.1.0.tgz` (the `bun pm pack` / `npm pack` name). */
export const tarballName = (name: string, version: string) => `${name.replace(/^@/, "").replace("/", "-")}-${version}.tgz`;
export const releaseUrl = (name: string, version: string, repository = RELEASE_REPOSITORY) =>
  `https://github.com/${repository}/releases/download/sdk-v${version}/${tarballName(name, version)}`;

type PackageJson = { name?: string; version?: string; overrides?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; peerDependencies?: Record<string, string> };
const readJson = async <T>(path: string) => JSON.parse(await readFile(path, "utf8")) as T;

async function workspaces() {
  const dirs = (await readdir(join(root, "plugins"), { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => join(root, "plugins", entry.name));
  return [root, ...dirs.filter(dir => existsSync(join(dir, "package.json")))];
}

/** Returns problems; empty when every @zoer/* dependency resolves through an existing override. */
export async function checkSdkSource(): Promise<string[]> {
  const problems: string[] = [];
  const manifest = await readJson<PackageJson>(join(root, "package.json"));
  const overrides = manifest.overrides ?? {};
  const versions = new Set<string>();
  for (const name of SDK_PACKAGES) {
    const spec = overrides[name];
    if (!spec) { problems.push(`package.json overrides has no entry for ${name}`); continue; }
    const vendor = /^file:vendor\/sdk\/(.+)$/.exec(spec);
    const release = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/sdk-v([^/]+)\/(.+)$/.exec(spec);
    if (vendor) {
      if (!existsSync(join(vendorDir, vendor[1]!))) problems.push(`${name}: ${spec} does not exist (run bun run sdk vendor <zoer>/sdk)`);
      const version = /-(\d+\.\d+\.\d+(?:-[\w.]+)?)\.tgz$/.exec(vendor[1]!)?.[1];
      if (version) versions.add(version);
    } else if (release) {
      versions.add(release[1]!);
      if (release[2] !== tarballName(name, release[1]!)) problems.push(`${name}: release asset ${release[2]} should be ${tarballName(name, release[1]!)}`);
    } else problems.push(`${name}: override ${spec} must be file:vendor/sdk/<tarball> or a sdk-v<version> release URL`);
  }
  if (versions.size > 1) problems.push(`SDK overrides mix versions: ${[...versions].join(", ")}`);
  for (const dir of await workspaces()) {
    const pkg = await readJson<PackageJson>(join(dir, "package.json"));
    for (const field of ["dependencies", "devDependencies", "peerDependencies"] as const) {
      for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
        if (!name.startsWith("@zoer/")) continue;
        const where = `${pkg.name ?? dir} ${field}`;
        if (!(SDK_PACKAGES as readonly string[]).includes(name)) problems.push(`${where}: ${name} is not an SDK package`);
        else if (!versions.has(spec)) problems.push(`${where}: ${name}@${spec} must name the overridden SDK version (${[...versions].join(", ")})`);
      }
    }
  }
  return problems;
}

async function setOverrides(make: (name: string) => string) {
  const path = join(root, "package.json");
  const manifest = await readJson<PackageJson & Record<string, unknown>>(path);
  manifest.overrides = { ...manifest.overrides, ...Object.fromEntries(SDK_PACKAGES.map(name => [name, make(name)])) };
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`);
}

async function vendoredVersion() {
  const source = await readJson<{ version: string }>(join(vendorDir, "SOURCE.json"));
  return source.version;
}

async function run(command: string[], cwd: string) {
  const child = Bun.spawn(command, { cwd, stdout: "inherit", stderr: "inherit" });
  if (await child.exited !== 0) throw new Error(`${command.join(" ")} failed in ${cwd}`);
}

/** Packs every SDK package of `sdkDir` (a Zoer checkout's `sdk/`) into vendor/sdk. */
async function vendor(sdkDir: string) {
  const sdk = resolve(sdkDir);
  const version = (await readJson<PackageJson>(join(sdk, "package.json"))).version;
  if (!version) throw new Error(`${sdk}/package.json has no version`);
  const scratch = await mkdtemp(join(tmpdir(), "zoer-sdk-"));
  try {
    // Pack from a copy so the checkout is never written to.
    await cp(sdk, join(scratch, "sdk"), { recursive: true, filter: source => !source.includes("/node_modules") });
    const out = join(scratch, "out");
    const packer = join(scratch, "sdk/scripts/pack-release.ts");
    if (existsSync(packer)) await run(["bun", packer, "--out", out], join(scratch, "sdk"));
    else for (const name of SDK_PACKAGES) await run(["bun", "pm", "pack", "--destination", out, "--quiet"], join(scratch, "sdk/packages", name.split("/")[1]!));
    await rm(vendorDir, { recursive: true, force: true });
    await cp(out, vendorDir, { recursive: true });
    const files = (await readdir(vendorDir)).filter(file => file.endsWith(".tgz")).sort();
    for (const name of SDK_PACKAGES) if (!files.includes(tarballName(name, version))) throw new Error(`packing did not produce ${tarballName(name, version)}`);
    const git = (args: string[]) => Bun.spawnSync(["git", ...args], { cwd: sdk }).stdout.toString().trim();
    const source = {
      version,
      packedFrom: "zoer sdk/",
      commit: git(["rev-parse", "HEAD"]) || "unknown",
      dirty: git(["status", "--porcelain", "--", "."]) !== "",
      packer: existsSync(packer) ? "sdk/scripts/pack-release.ts" : "bun pm pack",
      license: "MIT, Copyright (c) the Zoer authors (Zoer's sdk/). The tarballs carry no LICENSE file; the same MIT text is this repository's LICENSE.",
      files: Object.fromEntries(await Promise.all(files.map(async file => [file, createHash("sha256").update(await readFile(join(vendorDir, file))).digest("hex")]))),
    };
    await writeFile(join(vendorDir, "SOURCE.json"), `${JSON.stringify(source, null, 2)}\n`);
    console.log(`Vendored SDK ${version} (${source.commit.slice(0, 12)}${source.dirty ? ", dirty" : ""}) into vendor/sdk.`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "check") {
    const problems = await checkSdkSource();
    for (const problem of problems) console.error(`error: ${problem}`);
    if (problems.length) process.exit(1);
    console.log("SDK source: every @zoer/* dependency resolves through package.json overrides.");
  } else if (command === "use" && args[0] === "vendor") {
    const version = await vendoredVersion();
    await setOverrides(name => `file:vendor/sdk/${tarballName(name, version)}`);
    await run(["bun", "install"], root);
  } else if (command === "use" && args[0] === "release") {
    const version = args[1] ?? await vendoredVersion();
    await setOverrides(name => releaseUrl(name, version));
    await run(["bun", "install"], root);
  } else if (command === "vendor" && args[0]) {
    await vendor(args[0]);
  } else {
    console.error("Usage: bun run sdk <check | use vendor | use release [version] | vendor <zoer>/sdk>");
    process.exit(2);
  }
}
