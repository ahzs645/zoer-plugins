# Zoer plugins

This is a public repository. Read README.md first: it describes the layout, the standard, adding a plugin, the dev loop, releases and where the SDK comes from.

## Rules

- One plugin per `plugins/<id>/`; the directory name is the manifest `id`. Keep `manifest.json` and `package.json` versions equal and bump them for every release. Never reuse a released version.
- Depend on the SDK packages (`@zoer/api-types`, `@zoer/plugin-contracts`, `@zoer/plugin-sdk`, `@zoer/plugin-ui`, `@zoer/plugin-cli`) by version only. Do not import Zoer source, copy its types, vendor a CLI copy or hand-write `@zoer/plugin-ui` declarations. If the SDK lacks something, work around it inside the plugin with a note saying what to remove when the SDK catches up, and record the gap.
- Change where the SDK comes from only through the root `overrides` (`bun run sdk use vendor|release`); commit `package.json` and `bun.lock` together. Run `bun run sdk check`.
- Workers: TypeScript entry per handler in `src/workers/`, built by `scripts/build-plugin.ts`, using `runWorker()`. Keep logic in testable modules and test it through `runWorker` with a fake transport.
- Native workspaces: default export taking `{ host }`, root element with class `zoer-native-<id>`, imports limited to `NATIVE_WORKSPACE_SHARED_MODULES`, no dynamic `import()`. Call the host only as `host.request("<literal>", { ... })` with literal `actionId`/`alias` so `bun run conformance` sees them. Read/local-write actions use `action`; external writes use `action.request` and the host's approval card.
- Plugins use generic Zoer services only (adapters, endpoints, catalogs, actions, approvals, schedules). Do not ask for plugin-specific host code. Never put secrets, keys, tokens, personal data, private hostnames or IPs, personal emails or local paths in any file. Run `bun run hygiene` before every commit; put your own private hostnames in the gitignored `.hygiene.local` (one regular expression per line).
- Do not create the GitHub repository, push, publish releases or deploy unless the person you work for asks.

## Validate

Use Bun 1.4.4 (`packageManager`). Start small and widen:

```sh
bun install --frozen-lockfile
bun run plugin <id> test && bun run plugin <id> typecheck && bun run plugin <id> conformance
bun run typecheck && bun run test && bun run check     # what CI runs
```

`bun run check` builds every plugin, validates with the host's validator (`@zoer/plugin-contracts` through `zoer-plugin test`), runs conformance, writes unsigned releases and scans what would ship. A local build is not a deployment; report local checks, installs on a Zoer server and browser verification separately.
