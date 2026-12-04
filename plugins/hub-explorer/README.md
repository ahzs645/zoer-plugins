# Hub Explorer

A small integration plugin demonstrating Zoer-owned adapters. It contains no CLI installer, credentials, or provider-specific execution code. Both search actions call the host's Hugging Face adapter through a run-bound ticket.

Create a Hugging Face connection under Settings → Adapters → Adapters & connections. Public search needs no token. Grant this plugin `models.list` and `datasets.list`; bind alias `hub` if several granted connections match. Open Hub Explorer from the plugin workspace and run a search.

## How it uses the adapter

The manifest declares, per action, a `requiredAdapters` entry: alias `hub`, `adapterId: "hugging-face"` and the single operation the action needs (`models.list` or `datasets.list`), with the `runtime-resources` capability. Zoer binds the alias to one of the user's adapter connections and hands the worker a rotating ticket for it, never a token or address. The worker (`src/search.ts`, built to `worker/search.js`) calls `context.adapter("hub").invoke(operation, { search, limit })` from `@zoer/plugin-sdk` and returns `{ rows: [{ id, downloads, likes }] }`, at most 50 rows. Any failure is reported as `adapter_failed`.

## Development

```sh
bun run plugin hub-explorer test
bun run plugin hub-explorer conformance
bun run plugin hub-explorer dev --zoer https://YOUR_ZOER --enable
```
