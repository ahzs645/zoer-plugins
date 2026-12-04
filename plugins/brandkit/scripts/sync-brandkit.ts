#!/usr/bin/env bun
/**
 * Audited source boundary for vendor/brandkit (ported from Zoer's backend/scripts/sync-brandkit.mjs).
 * Reads immutable Git objects, never a mutable source worktree.
 *
 *   bun plugins/brandkit/scripts/sync-brandkit.ts check
 *   bun plugins/brandkit/scripts/sync-brandkit.ts update <full commit> --source <brandkit checkout>
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const VENDOR_DIR = resolve(import.meta.dir, "../vendor/brandkit");
export const UPSTREAM_REPOSITORY = "https://github.com/ahzs645/brandkit.git";
export const SOURCES = ["src/pack/format.js", "src/pack/host.js", "src/pack/host.d.ts", "src/pack/archive-node.js", "src/pack/archive-node.d.ts", "src/pack/catalog-cli.js"];
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const baseName = (path: string) => path.split("/").pop()!;

/** Throws unless every pinned file matches `upstream.json`; returns the pinned commit. */
export function checkPin(root = VENDOR_DIR): string {
  const pin = JSON.parse(readFileSync(join(root, "upstream.json"), "utf8")) as { repository: string; commit: string; files: Array<{ source: string; file: string; sha256: string }> };
  if (pin.repository !== UPSTREAM_REPOSITORY || !/^[a-f0-9]{40}$/.test(pin.commit) || pin.files.length !== SOURCES.length) throw new Error("Invalid brandkit source pin.");
  for (const [index, file] of pin.files.entries()) {
    if (file.source !== SOURCES[index] || file.file !== baseName(SOURCES[index]!) || digest(readFileSync(join(root, file.file))) !== file.sha256) {
      throw new Error(`Brandkit source differs from its pin: ${file.source}`);
    }
  }
  return pin.commit;
}

function update(commit: string, source: string, root = VENDOR_DIR) {
  mkdirSync(root, { recursive: true });
  const files = SOURCES.map(path => {
    const bytes = execFileSync("git", ["-C", resolve(source), "show", `${commit}:${path}`], { maxBuffer: 1024 * 1024 });
    return { source: path, file: baseName(path), sha256: digest(bytes), bytes };
  });
  for (const file of files) writeFileSync(join(root, file.file), file.bytes);
  writeFileSync(join(root, "upstream.json"), `${JSON.stringify({ repository: UPSTREAM_REPOSITORY, commit, files: files.map(({ source, file, sha256 }) => ({ source, file, sha256 })) }, null, 2)}\n`);
}

if (import.meta.main) {
  const [command = "check", commit, flag, source] = process.argv.slice(2);
  if (command === "update") {
    if (!/^[a-f0-9]{40}$/.test(commit ?? "") || flag !== "--source" || !source) throw new Error("Usage: sync-brandkit.ts update <full commit> --source <brandkit checkout>");
    update(commit!, source);
  } else if (command !== "check" || commit !== undefined) throw new Error("Usage: sync-brandkit.ts check | update <full commit> --source <checkout>");
  const pinned = checkPin();
  console.log(`Verified brandkit ${pinned}: ${SOURCES.length} source files.`);
}
