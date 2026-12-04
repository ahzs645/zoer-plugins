# Brandkits

Load brand pack ZIPs or public GitHub repositories into your own library, keep several brands and versions side by side, and select them in Zoer chats with `@brandkit`. Formerly built into Zoer; this package replaces it and keeps every saved `@brandkit:<key>` reference working.

Brand packs are passive reference material. Nothing in a pack runs: HTML, SVG and scripts are stored as files, and chats read them as untrusted text. Zoer ships no packs; fonts, logos and templates belong to the packs people load.

## How it works

- **Per-person library.** `catalogScope: "user"` gives everyone their own plugin catalog. Each loaded brand is a record of kind `brand` whose ID is the brand key, with the brand's files and a portable ZIP attached as catalog files.
- **Chat references.** `chatReferences` offers `brand` records as `@brandkit:<key>` (and `@brandkits` while searching). Zoer gives a chat that selects one the record's bounded `data.reference.context`, this plugin's guidance and [`skills/zoer-brandkits.md`](package/skills/zoer-brandkits.md), and the generic `chat_list_reference_files`, `chat_read_reference_file` and `chat_copy_reference_to_workspace` tools over `data.reference.files` and `data.reference.archive`. No plugin code runs for chats.
- **Actions** run in an isolated worker (`src/actions.ts`, built to `worker/brandkit.js`):
  - `brands.preview` (read): parse an unattached catalog file holding a ZIP; list its brands with key, version, file count, warnings and colours.
  - `brands.fetch-github` (local write, `network-egress` to `api.github.com` and `codeload.github.com` only): validate a public github.com repository, resolve the branch, tag or commit to a fixed commit, download that commit's archive, check that it parses, and store it as an unattached catalog file. Returns `{ fileId, source, preview }`.
  - `brands.import` (local write): store the chosen brands of an unattached ZIP, or finish brands Zoer's migration left as `brand-pending` records.
- **Screens** are a native workspace (`src/native`): your brands with colour swatches; add brands from a ZIP upload, a public GitHub repository or the server's supplied packs; preview, choose and load; brand files and downloads; removal; and moving brands from the former built-in library.

Brand keys are computed exactly as Zoer's built-in Brandkits did (`sha256(root + archive)`, the nested pack's own bytes for catalogued ZIPs), so references in saved chats and migrated libraries match. `tests/packs.test.ts` pins keys computed by the former host code.

## Records

A `brand` record (`id` = key, `title` = brand name) has this `data`:

```jsonc
{
  "key": "<64 hex>", "id": "firstform", "name": "First Form", "version": "1.0",
  "root": "repo/brands/firstform/",          // folder of brand.json in the original ("" for a standalone pack)
  "sha256": "<64 hex>",                       // of the original archive (the nested ZIP for catalogued packs)
  "fileCount": 12, "bytes": 482113, "warnings": ["…"],
  "source": { "kind": "upload" | "github" | "bundled", "label": "…", "repository": "…", "ref": "…", "commit": "…" },
  "importedAt": "2026-12-04T00:00:00.000Z",
  "colors": ["#035642", "#b79527"],           // up to four plain hex swatches
  "reference": {
    "description": "1.0 · team/brands",
    "context": { /* bounded identity summary, at most 12,000 characters as JSON */ },
    "files": [{ "path": "USE.md", "fileId": "…" }],
    "archive": { "fileId": "…", "name": "firstform.zip" }
  }
}
```

While an import writes files the record has kind `brand-importing`; it becomes `brand` with the final commit. Zoer's migration writes `brand-pending` records (`id` = key, `data` = `{ fileId, root, source, importedAt, name, id, version }`) plus one unattached original per record. `brands.import` with `keys` and no `fileId` overwrites each pending record with the `brand` record of the same ID (an upsert; record IDs are unique across kinds) and keeps `source` and `importedAt`. An interrupted move keeps the pending data under `data.pending`, so it can be retried.

Workers cannot list or delete catalog files, so the workspace does: it deletes an upload after its brands are loaded (or when the preview is abandoned), deletes the originals `brands.import` reports in `consumedFileIds` (only after the commit that replaced their pending records), prunes files a record no longer references, and on removal deletes the record and then its files.

## Limits

- **20 MiB per ZIP or GitHub snapshot.** Plugin workers read and write at most 20 MiB per catalog file (Zoer's built-in version allowed 32 MiB). Zoer's migration reports brands whose original is larger instead of moving them.
- **40 MiB stored per brand** (its files once each, plus its ZIP). A worker sends what it writes to Zoer as base64 within a 64 MiB output budget, so one `brands.import` run stores at most one such budget; the workspace runs it again for the remaining brands.
- 128 MiB expanded per archive, 16 MiB per file, 4,000 entries per ZIP (upstream archive limits); 100 brands per import and per library; a chat lists the first 2,000 files of a brand, the rest are only in its ZIP.
- ZIP64, encryption, links, special files, path traversal, duplicate paths, unsupported compression and failed checksums are rejected by the pinned upstream contract.
- Worker runs take about 20 seconds on a Kubernetes runner; the workspace shows what it is doing and for how long.

## Supplied packs

An operator can offer packs to everyone by placing a [`brandkit-catalog` v1](https://github.com/ahzs645/brandkit/blob/main/docs/brand-packs.md) `catalog.json` and the ZIPs it lists in `PLUGIN_ASSETS_DIR/brandkit/` (for example `packs/<id>.zip`). The workspace offers each entry that names a local asset with a SHA-256 and size, verifies both before uploading the ZIP to the person's library, and shows nothing when there are no assets.

## Upstream format code

`vendor/brandkit/` is a byte-for-byte snapshot of the pack host API from [brandkit](https://github.com/ahzs645/brandkit), pinned by commit and SHA-256 in `upstream.json`. It is not covered by this repository's MIT licence; see [its README](vendor/brandkit/README.md). `bun plugins/brandkit/scripts/sync-brandkit.ts check` verifies it, and the plugin tests run the same check.

## Requirements

A Zoer with per-person plugin catalogs, plugin chat references and the operator assets bridge (`assets.list`, `assets.read`).
