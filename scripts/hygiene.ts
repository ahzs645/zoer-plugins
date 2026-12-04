#!/usr/bin/env bun
/**
 * Public-repository hygiene: fails when a tracked file (or a built package) contains
 * a private IPv4 address, a personal email address, a private key, a token-shaped
 * secret or a local home-directory path. Operators can add their own private
 * hostnames, one regular expression per line, in the gitignored `.hygiene.local`
 * so they are checked without being published.
 *
 *   bun run hygiene            tracked files plus anything staged
 *   bun run hygiene <dir...>   also scan these directories (e.g. built packages)
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const RULES: Array<[string, RegExp]> = [
  ["private IPv4 address", /\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/],
  ["email address", /(?<![:\/])\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b)(?!users\.noreply\.github\.com\b)(?!anthropic\.com\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/],
  ["private key", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ["token", /\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}|\bhf_[A-Za-z0-9]{30,}|\bsk-[A-Za-z0-9-]{32,}|\bAKIA[0-9A-Z]{16}\b/],
  ["home directory path", /\/Users\/[A-Za-z0-9._-]+\/|\/home\/(?!runner\b|kasm-user\b)[A-Za-z0-9._-]+\//],
];
const local = join(root, ".hygiene.local");
if (existsSync(local)) for (const line of readFileSync(local, "utf8").split("\n").map(item => item.trim()).filter(item => item && !item.startsWith("#"))) RULES.push(["private pattern from .hygiene.local", new RegExp(line, "i")]);

// Placeholder emails that are fine in documentation and lockfiles.
const ALLOWED = [/noreply@anthropic\.com/, /git@github\.com/];
const SKIP = /(^|\/)(bun\.lock|LICENSE)$|\.(?:tgz|zip|png|jpg|ico|woff2?)$/;

function tracked() {
  const out = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root }).stdout.toString();
  return out.split("\0").filter(Boolean).map(path => join(root, path));
}
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap(name => { const path = join(dir, name); return statSync(path).isDirectory() ? walk(path) : [path]; });
}

const files = [...new Set([...tracked(), ...process.argv.slice(2).flatMap(dir => walk(resolve(dir)))])].filter(path => existsSync(path) && !SKIP.test(path));
const findings: string[] = [];
for (const path of files) {
  const lines = readFileSync(path, "utf8").split("\n");
  lines.forEach((line, index) => {
    for (const [label, rule] of RULES) {
      const match = rule.exec(line);
      if (match && !ALLOWED.some(allowed => allowed.test(match[0]))) findings.push(`${relative(root, path)}:${index + 1}: ${label}: ${match[0].slice(0, 60)}`);
    }
  });
}
for (const finding of findings) console.error(finding);
if (findings.length) { console.error(`Hygiene check failed: ${findings.length} finding(s).`); process.exit(1); }
console.log(`Hygiene check passed (${files.length} files).`);
