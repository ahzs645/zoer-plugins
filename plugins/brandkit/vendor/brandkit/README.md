# Brandkit host API source pin

A small, byte-for-byte snapshot of the host pack contract maintained in
[`ahzs645/brandkit`](https://github.com/ahzs645/brandkit). `upstream.json` records
the exact commit and the SHA-256 of each allowlisted source file. The worker
bundles these files; at run time they need only Bun/Node and `fflate`. They do
not include the renderer, the UI, real brands, credentials or a web service.

**Licence.** These six files are not covered by this repository's MIT licence.
The upstream package is owned by its author and marked UNLICENSED; this snapshot
grants no new licence.

Do not patch these files. Make reusable changes in brandkit, then pin the
reviewed commit (from the repository root):

```sh
bun plugins/brandkit/scripts/sync-brandkit.ts update <40-character-commit> --source /path/to/brandkit
bun plugins/brandkit/scripts/sync-brandkit.ts check
```

Updates read immutable Git objects, never working-tree files. Installing and
building make no network requests for this source. `bun run plugin brandkit test`
verifies every byte against `upstream.json`; review upstream changes and rerun
the plugin tests on every update.

The plugin owns per-person storage, GitHub downloads, previews, reference
scoping and asset delivery. The shared API owns archive validation, brand, alias
and library interpretation, summaries and catalog validation.
