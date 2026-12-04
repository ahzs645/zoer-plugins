/** `bun run plugin new <id>`: a minimal plugin that follows the repository conventions. */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { repoRoot } from "./plugins";

export async function scaffoldPlugin(id: string) {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(id)) throw new Error("Plugin ids are lowercase letters, digits and dashes.");
  const dir = join(repoRoot, "plugins", id);
  if (existsSync(dir)) throw new Error(`plugins/${id} already exists.`);
  const overrides = (JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8")) as { overrides: Record<string, string> }).overrides;
  const sdkVersion = /-(\d+\.\d+\.\d+[^/]*?)\.tgz$/.exec(overrides["@zoer/plugin-sdk"] ?? "")?.[1] ?? "0.1.0";
  const files: Record<string, string> = {
    "package.json": `${JSON.stringify({ name: `@zoer-plugins/${id}`, version: "0.1.0", private: true, type: "module", dependencies: { "@zoer/plugin-sdk": sdkVersion } }, null, 2)}\n`,
    "tsconfig.json": `${JSON.stringify({ extends: "../../tsconfig.base.json", include: ["src", "tests"] }, null, 2)}\n`,
    "manifest.json": `${JSON.stringify({
      id, name: id, version: "0.1.0", description: "A Zoer integration plugin.", author: "Zoer contributors", type: "integration",
      integration: {
        apiVersion: "1",
        actions: [{
          id: "hello.read", title: "Say hello", description: "Return a greeting.", effect: "read", approval: "never",
          execution: { kind: "isolated-process", handler: "worker/hello.js" },
          inputSchema: { type: "object", additionalProperties: false, properties: { name: { type: "string", maxLength: 80 } } },
          resourceLimits: { timeoutMs: 10000, maxOutputBytes: 65536 }, idempotent: true,
        }],
      },
    }, null, 2)}\n`,
    "src/hello.ts": `import type { WorkerContext } from "@zoer/plugin-sdk";\n\nexport function hello(context: WorkerContext) {\n  const name = (context.request.input as { name?: string } | null)?.name?.trim() || "Zoer";\n  return { message: \`Hello, \${name}\` };\n}\n`,
    "src/workers/hello.ts": `import { runWorker } from "@zoer/plugin-sdk";\nimport { hello } from "../hello";\n\nawait runWorker(hello);\n`,
    "tests/hello.test.ts": `import { expect, test } from "bun:test";\nimport { runWorker, type RunnerRequest } from "@zoer/plugin-sdk";\nimport { hello } from "../src/hello";\n\ntest("greets by name", async () => {\n  const request = { protocolVersion: "1", kind: "integration-action", plugin: { id: "${id}", version: "0.1.0" }, action: { id: "hello.read" }, run: { id: "run-1" }, input: { name: "Ada" }, grants: { capabilities: [], databases: [] } } as RunnerRequest;\n  const written: unknown[] = [];\n  await runWorker(hello, { next: async () => request, write: value => written.push(value) });\n  expect(written).toEqual([{ protocolVersion: "1", runId: "run-1", ok: true, output: { message: "Hello, Ada" } }]);\n});\n`,
    "README.md": `# ${id}\n\nDescribe what the plugin does, what it needs from the user and what it never does.\n`,
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content, { flag: "wx" });
  }
  console.log(`Created plugins/${id}. Run bun install, then bun run plugin ${id} conformance.`);
}
