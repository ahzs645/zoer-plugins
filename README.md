# Zoer plugins

Plugins for Zoer, each released on its own as a GitHub Release `<plugin-id>-v<version>` that Zoer installs from. Zoer keeps only generic, reviewed services (adapters, endpoints, catalogs, actions, approvals); everything specific to a plugin — its manifest, workers and screens — lives here.

| Plugin | What it is |
|---|---|
| [`brandkit`](plugins/brandkit) | Brandkits: load brand pack ZIPs or public GitHub repositories into a per-person library and select brands in chat with `@brandkit`. Native workspace, isolated worker, chat references. |
| [`home-assistant`](plugins/home-assistant) | Live entities, on/off controls and reviewed update installs for a Home Assistant on your network. Native workspace, isolated worker, `localNetwork` endpoint. |
| [`hub-explorer`](plugins/hub-explorer) | Search Hugging Face models and datasets through Zoer's Hugging Face adapter. Isolated worker. |
| [`hugging-face`](plugins/hugging-face) | The official `hf` CLI as an optional terminal tool on Zoer computers. Declarative `ai-provider` manifest, no code. |
| [`meeting-transcription`](plugins/meeting-transcription) | Societyer's transcription queue and settings, plus the WhisperX processor that runs on a separate server. Native workspace, isolated worker, endpoint connections. |

## Layout

```
package.json          one Bun workspace (plugins/*), Bun version, SDK overrides, root scripts
bun.lock              committed; CI installs with --frozen-lockfile
tsconfig.base.json    shared compiler options; tsconfig.json typechecks everything with tsgo
scripts/              the shared tooling: plugin CLI wrapper, builder, checks
plugins/<id>/
  manifest.json       the plugin manifest; `id` equals the directory name
  package.json        name @zoer-plugins/<id>, version = manifest version, SDK deps by version
  README.md
  src/workers/<n>.ts  -> worker/<n>.js for each isolated-process handler (uses runWorker)
  src/native/         -> native/index.js + native/style.css when the manifest declares workspace.native
  package/            optional files copied verbatim into the package
  tests/              Bun tests; Python suites are listed in package.json "zoer.pythonTests"
  dist/               build output (ignored): package/ tree, release/ zip + descriptor
```

## The standard

- **SDK as versioned dependencies.** Plugins depend on `@zoer/api-types`, `@zoer/plugin-contracts`, `@zoer/plugin-sdk`, `@zoer/plugin-ui` and `@zoer/plugin-cli` by version. Never import Zoer source and never copy its types.
- **Workers** are TypeScript on `runWorker()` from `@zoer/plugin-sdk`, bundled into one file per handler.
- **Native workspaces** import only the modules Zoer shares (`NATIVE_WORKSPACE_SHARED_MODULES` from `@zoer/api-types`: React, React Query and `@zoer/plugin-ui/*`), with no dynamic `import()`. Styles are Tailwind utilities over Zoer's theme variables, scoped to `.zoer-native-<id>`. The builder enforces all of it.
- **One CLI.** `bun run plugin <id> <command>` wraps `zoer-plugin` from `@zoer/plugin-cli` for every plugin.
- **One CI.** `.github/workflows/check.yml` checks every plugin; `release.yml` publishes one plugin per tag.
- **Bun 1.4.4** (`packageManager`, also read by CI), tsgo typecheck (`bun run typecheck:tsc` for classic tsc).

## Commands

```sh
bun install --frozen-lockfile
bun run typecheck                 # every plugin and script
bun run test                      # Bun tests + Python suites
bun run check [id...]             # build, validate, conformance, unsigned release, hygiene
bun run conformance [id...]       # native bridge methods, action IDs and endpoint aliases
bun run hygiene [dir...]          # no private IPs, emails, keys or home paths in what we publish

bun run plugin list
bun run plugin <id> build | typecheck | test | validate | conformance | pack | digest | release
bun run plugin <id> sign --key key.pem --key-id my-key
bun run plugin <id> dev --zoer https://YOUR_ZOER --enable
bun run plugin new <id>           # scaffold a plugin that follows the conventions
```

## Adding a plugin

1. `bun run plugin new <id>` (or move a plugin in, keeping its id), then `bun install`.
2. Write `manifest.json`; put worker code in `src/` with one entry per handler in `src/workers/`, and the workspace UI in `src/native/index.tsx` if the manifest declares `workspace.native` (add `workspace:native` to `permissions`).
3. Native UI talks to Zoer only through `host.request("<method>", { ... })` with string literals for the method, `actionId` and endpoint `alias`, so `bun run conformance` can check them. Use `action` for read/local-write actions and `action.request` for anything that needs approval.
4. `bun run plugin <id> test` and `bun run check <id>` must pass. Keep `package.json` and `manifest.json` versions equal.
5. Plugins that add host permissions need Zoer's existing review when users upgrade; a plugin release cannot add a host capability Zoer lacks.

## Development against a Zoer server

`bun run plugin <id> dev --zoer https://YOUR_ZOER --enable` builds, uploads the package as a labelled development install (`<next patch>-dev.<time>`), enables it, and repeats on every change under `plugins/<id>`. Authenticate with `ZOER_TOKEN` from a pairing link: `bun run plugin pair '<link>'` prints the exports. Servers in open-access mode need no token. Upgrades that add permissions stay staged for review in Extensions. Use the real server for browser checks; tests here do not stand in for them.

## Releasing

1. Bump `version` in `plugins/<id>/manifest.json` and `plugins/<id>/package.json`, commit, and run `bun run check <id>`.
2. Tag and push: `git tag <id>-v<version> && git push origin <id>-v<version>`.
3. `release.yml` checks the tag against both versions, tests and builds that plugin, signs it when `ZOER_PLUGIN_SIGNING_KEY` and `ZOER_PLUGIN_KEY_ID` are set (otherwise it warns and publishes unsigned), and creates the release with `<id>-<version>.zip` and `zoer-plugin.json`. Releases are not marked "latest", because one repository carries many plugins.
4. In Zoer, install from repository `ahzs645/zoer-plugins` with the plugin id (Zoer picks that plugin's newest `<id>-v*` release, and its update checker follows the same tags) or with an exact tag. Zoer's Repos → Plugin builds and Git installs expect one plugin per repository, so use releases or `dev` for plugins from this repository.

## Where the SDK comes from

The root `package.json` `overrides` block is the one place that decides it. Every `@zoer/*` dependency, in a plugin or inside the SDK, resolves through it and never through a registry; `bun run sdk check` (run by CI) fails otherwise.

- It points at the release assets `https://github.com/ahzs645/zoer-plugins/releases/download/sdk-v<version>/zoer-<package>-<version>.tgz` (today `sdk-v0.2.0`, packed from Zoer commit 97bfb145); `bun.lock` records each tarball's integrity.
- To test against an unreleased SDK, pack it from a Zoer checkout with `bun run sdk vendor <zoer>/sdk` (writes `vendor/sdk/` with a `SOURCE.json` naming the commit) and `bun run sdk use vendor`; switch back with `bun run sdk use release <version>`. Don't commit `vendor/sdk`.
- Publishing the SDK release (from a Zoer checkout): `bun sdk/scripts/pack-release.ts --out out --base-url https://github.com/ahzs645/zoer-plugins/releases/download/sdk-v<version>`, then attach `out/*` to a release `sdk-v<version>` of this repository. `release.yml` ignores `sdk-v*` tags.
- A new SDK version: update the overrides (vendor or release) and every plugin's `@zoer/*` version together; `bun run sdk check` enforces one version.

## License

MIT, see [LICENSE](LICENSE). The SDK tarballs (the `sdk-v*` release assets) are Zoer's `sdk/` packages, also MIT, copyright the Zoer authors; they carry no LICENSE file of their own; this repository's LICENSE has the same text.
