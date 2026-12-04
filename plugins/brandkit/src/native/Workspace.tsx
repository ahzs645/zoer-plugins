import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, GitBranch, Palette, Plus, RefreshCw, Upload } from "lucide-react";
import Btn from "@zoer/plugin-ui/button";
import { ActionMenu, Field, InlineAlert, Modal, Section, StatusBadge, useDialogs } from "@zoer/plugin-ui/controls";
import { PluginPage } from "@zoer/plugin-ui/workspace";
import type { PluginCatalogRecord } from "@zoer/api-types";
import { MAX_PACK_BYTES, MAX_PACK_MIB, formatMiB, type BrandRecordData, type BrandSource, type PendingBrandData, type PreviewResult } from "../model";
import type { Bridge } from "./bridge";
import { importAll, saveBlob } from "./flows";
import { ImportSession } from "./import-session";
import { readSuppliedPack, suppliedPacks, type SuppliedPack } from "./supplied";

export const libraryKey = ["brandkit", "library"] as const;
export const suppliedKey = ["brandkit", "supplied"] as const;

interface Draft { fileId: string; source: BrandSource; preview: PreviewResult }
interface Busy { label: string; startedAt: number }

/** A small colour strip from the pack's own palette; packs without one keep the generic icon. */
function BrandSwatches({ colors, className = "" }: { colors?: string[]; className?: string }) {
  if (!colors?.length) return <Palette aria-hidden="true" className={`h-5 w-5 shrink-0 text-text-muted ${className}`} />;
  return <span aria-hidden="true" className={`flex h-5 w-14 shrink-0 overflow-hidden rounded border border-border-muted ${className}`}>{colors.map(color => <span key={color} className="min-w-0 flex-1" style={{ backgroundColor: color }} />)}</span>;
}

/** Worker runs take tens of seconds on a cluster runner, so show what is happening and for how long. */
function Progress({ busy }: { busy: Busy | null }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => tick(value => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);
  if (!busy) return null;
  const seconds = Math.max(0, Math.round((Date.now() - busy.startedAt) / 1000));
  return <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm text-text-secondary">
    <RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin" />{busy.label}{seconds >= 2 ? ` · ${seconds} s` : ""}
  </p>;
}

const data = (record: PluginCatalogRecord) => record.data as unknown as BrandRecordData;

export default function Workspace({ bridge }: { bridge: Bridge }) {
  const client = useQueryClient();
  const dialogs = useDialogs();
  const library = useQuery({ queryKey: libraryKey, queryFn: () => bridge.library() });
  const supplied = useQuery({ queryKey: suppliedKey, queryFn: () => suppliedPacks(bridge), retry: false });
  const [adding, setAdding] = useState(false);
  const [repository, setRepository] = useState("");
  const [revision, setRevision] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [detail, setDetail] = useState<PluginCatalogRecord | null>(null);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [session] = useState(() => new ImportSession(fileId => bridge.deleteFile(fileId)));
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; void session.close().catch(() => undefined); }; }, [session]);

  const status = (label: string) => { if (mounted.current) setBusy(current => ({ label, startedAt: current?.startedAt ?? Date.now() })); };
  async function run(label: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy({ label, startedAt: Date.now() }); setError(""); setNotice("");
    try { await work(); } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : "Brandkits could not finish that."); } finally { if (mounted.current) setBusy(null); }
  }
  const refresh = () => client.invalidateQueries({ queryKey: libraryKey });

  async function openImport() { const token = await session.begin(); if (mounted.current && token === session.token) { setDraft(null); setAdding(true); } }
  /** Stores or fetches a ZIP, previews it, and keeps it as the session's draft. */
  async function previewSource(load: () => Promise<{ fileId: string; source: BrandSource; preview?: PreviewResult }>, open = false) {
    if (open) await openImport();
    const token = session.token;
    const loaded = await load();
    if (!await session.accept(token, loaded.fileId)) return;
    status("Reading the brands in this ZIP…");
    const preview = loaded.preview ?? await bridge.preview(loaded.fileId).catch(async cause => { await session.begin(); throw cause; });
    if (session.draft === loaded.fileId && mounted.current) { setDraft({ fileId: loaded.fileId, source: loaded.source, preview }); setSelected(preview.brands.map(brand => brand.key)); }
  }
  const uploadSource = (file: File) => async () => {
    if (file.size > MAX_PACK_BYTES) throw new Error(`ZIP files must be at most ${MAX_PACK_MIB} MiB.`);
    status("Uploading the ZIP…");
    const stored = await bridge.upload(file, file.name || "brands.zip");
    return { fileId: stored.id, source: { kind: "upload" as const, label: (file.name || "Uploaded ZIP").slice(0, 200) } };
  };
  const githubSource = (repo: string, ref?: string) => async () => {
    status("Downloading the repository from GitHub…");
    const fetched = await bridge.fetchGithub(repo, ref);
    return { fileId: fetched.fileId, source: fetched.source, preview: fetched.preview };
  };
  const suppliedSource = (pack: SuppliedPack) => async () => {
    status(`Checking ${pack.name}…`);
    const file = await readSuppliedPack(bridge, pack);
    const stored = await bridge.upload(file, file.name);
    return { fileId: stored.id, source: { kind: "bundled" as const, label: "Supplied brand packs" } };
  };
  function closeImport() {
    setAdding(false); setDraft(null);
    void session.close().catch(cause => { if (mounted.current) setError(cause instanceof Error ? cause.message : "Could not remove the uploaded ZIP."); });
  }
  async function changeSource() { await session.begin(); if (mounted.current) setDraft(null); }
  async function load(current: Draft) {
    const outcome = await importAll(bridge, { fileId: current.fileId, keys: selected, source: current.source }, progress => status(`Loading brands (${progress.done} of ${progress.total})…`));
    await session.finish();
    if (mounted.current) { setDraft(null); setAdding(false); }
    await refresh();
    if (mounted.current) setNotice(`Loaded ${outcome.imported.length} ${outcome.imported.length === 1 ? "brand" : "brands"}.`);
  }
  async function finishMoving(pending: PluginCatalogRecord[]) {
    const outcome = await importAll(bridge, { keys: pending.map(record => record.id) }, progress => status(`Moving brands (${progress.done} of ${progress.total})…`));
    await refresh();
    if (!mounted.current) return;
    if (outcome.failed.length) setError(`${outcome.failed.length} ${outcome.failed.length === 1 ? "brand" : "brands"} could not be moved: ${outcome.failed.map(entry => entry.error).slice(0, 3).join(" ")}`);
    else setNotice(`Moved ${outcome.imported.length} ${outcome.imported.length === 1 ? "brand" : "brands"}.`);
  }
  async function download(fileId: string, name: string) { saveBlob(await bridge.readFile(fileId), name); }
  async function remove(record: PluginCatalogRecord) {
    if (!await dialogs.confirm({ title: `Remove ${record.title}?`, description: "This version and its files leave your library. Chat references to it become unavailable until you load the same pack again.", confirmLabel: "Remove", tone: "danger" })) return;
    await run(`Removing ${record.title}…`, async () => { await bridge.removeBrand(record.id); if (detail?.id === record.id) setDetail(null); await refresh(); });
  }

  const brands = [...(library.data?.brands ?? [])].sort((a, b) => a.title.localeCompare(b.title) || data(b).importedAt.localeCompare(data(a).importedAt));
  // Interrupted migrations stay pending; other interrupted imports can only be removed.
  const pending = [...(library.data?.pending ?? []), ...(library.data?.importing ?? []).filter(record => data(record).pending)];
  const interrupted = (library.data?.importing ?? []).filter(record => !data(record).pending);
  const offered = supplied.data ?? [];
  const errorText = error || library.error?.message || supplied.error?.message;
  const errorNotice = errorText && <InlineAlert error={errorText} />;
  const isBusy = Boolean(busy);
  const detailData = detail ? data(detail) : null;

  return <PluginPage title="Brandkits" badge={brands.length} primary={<Btn variant="primary" icon={<Plus className="h-4 w-4" />} disabled={isBusy} onClick={() => void run("Opening…", openImport)}>Add brands</Btn>}
    actions={[{ label: "Refresh", iconOnly: true, icon: <RefreshCw className="h-4 w-4" />, disabled: isBusy, onClick: () => { void library.refetch(); void supplied.refetch(); } }]}>
    {!adding && errorNotice}
    {!adding && <Progress busy={busy} />}
    {notice && <p role="status" className="text-sm text-text-secondary">{notice}</p>}
    <p className="text-sm text-text-secondary">Load ZIPs or public GitHub repositories, then type <strong>@brandkit</strong> in chat to choose one or more brands. References keep the imported version. Your library is yours alone.</p>
    {pending.length > 0 && <Section title="Brands to move" count={pending.length} description="These brands were in Zoer's former built-in library. Move them to keep using them in chat." action={<Btn variant="primary" size="sm" loading={isBusy} disabled={isBusy} onClick={() => void run("Moving brands…", () => finishMoving(pending))}>Finish moving {pending.length} {pending.length === 1 ? "brand" : "brands"}</Btn>}>
      <ul className="divide-y divide-border-muted">{pending.map(record => {
        const info = (record.kind === "brand-pending" ? record.data : data(record).pending) as PendingBrandData | undefined;
        return <li key={record.id} className="py-2 text-sm"><span className="font-medium text-text-heading">{record.title}</span><span className="text-xs text-text-muted">{info?.version ? ` · ${info.version}` : ""}{info?.source?.label ? ` · ${info.source.label}` : ""}</span></li>;
      })}</ul>
    </Section>}
    {(library.isPending || brands.length > 0) && <Section title="Loaded brands" count={brands.length}>
      {library.isPending ? <p role="status">Loading brands…</p> : <div className="divide-y divide-border-muted">
        {brands.map(record => {
          const kit = data(record);
          return <div key={record.id} className="flex min-w-0 items-start gap-3 py-3">
            <BrandSwatches colors={kit.colors} className="mt-3" />
            <div className="min-w-0 flex-1">
              <button className="min-h-11 max-w-full break-words text-left text-sm font-medium text-text-heading underline-offset-4 hover:underline" onClick={() => { setDetail(record); setFilter(""); }}>{record.title}</button>
              <p className="break-words text-xs text-text-muted">{kit.version} · {kit.source.label} · {kit.fileCount} files · {formatMiB(kit.bytes)} · {record.id.slice(0, 8)}</p>
              {kit.source.commit && <p className="mt-1 break-words text-xs text-text-muted">{kit.source.ref} · commit {kit.source.commit.slice(0, 12)}</p>}
              {!!kit.warnings.length && <p className="mt-1 text-xs text-text-secondary">{kit.warnings.length} shared library dependencies or asset notes. Open the brand to review.</p>}
            </div>
            <ActionMenu label={`Actions for ${record.title}`} items={[
              { label: "View files and rules", onClick: () => { setDetail(record); setFilter(""); }, disabled: isBusy },
              ...(kit.reference ? [{ label: "Download brand ZIP", icon: <Download className="h-4 w-4" />, onClick: () => void run("Downloading…", () => download(kit.reference!.archive.fileId, kit.reference!.archive.name)), disabled: isBusy }] : []),
              ...(kit.source.repository ? [{ label: "Check repository for updates", onClick: () => void run("Downloading the repository from GitHub…", () => previewSource(githubSource(kit.source.repository!, kit.source.ref), true)), disabled: isBusy }] : []),
              { label: "Remove", tone: "danger" as const, onClick: () => void remove(record), disabled: isBusy },
            ]} />
          </div>;
        })}
      </div>}
    </Section>}
    {interrupted.length > 0 && <Section title="Interrupted imports" count={interrupted.length} description="These imports stopped before they finished. Remove them, then add the brands again.">
      <ul className="divide-y divide-border-muted">{interrupted.map(record => <li key={record.id} className="flex min-w-0 items-center gap-3 py-2">
        <span className="min-w-0 flex-1 break-words text-sm">{record.title} <StatusBadge tone="warning">Incomplete</StatusBadge></span>
        <Btn size="sm" disabled={isBusy} onClick={() => void remove(record)}>Remove</Btn>
      </li>)}</ul>
    </Section>}
    {offered.length > 0 && <Section title="Supplied packs" description="Packs this Zoer server offers. Add one to your library, or use Add brands for your own." flush>
      <ul className="divide-y divide-border-muted">{offered.map(pack => <li key={pack.path} className="flex min-w-0 items-center gap-3 px-3 py-2 sm:px-4">
        <BrandSwatches />
        <div className="min-w-0 flex-1"><p className="truncate text-[13px] font-medium text-text-heading">{pack.name}</p><p className="text-xs text-text-muted">{pack.brandVersion ? `Version ${pack.brandVersion} · ` : ""}{formatMiB(pack.bytes)}{pack.bytes > MAX_PACK_BYTES ? ` · larger than ${MAX_PACK_MIB} MiB, cannot be added` : ""}</p></div>
        <Btn size="sm" aria-label={`Add ${pack.name}`} disabled={isBusy || pack.bytes > MAX_PACK_BYTES} onClick={() => void run(`Checking ${pack.name}…`, () => previewSource(suppliedSource(pack), true))}>Add</Btn>
      </li>)}</ul>
    </Section>}
    {!library.isPending && !brands.length && !pending.length && <p className="text-sm text-text-muted">No brands loaded yet. Use <strong>Add brands</strong> to upload a ZIP or preview a public GitHub repository.</p>}

    {adding && <Modal title={draft ? "Choose brands to load" : "Add brands"} focusKey={draft?.fileId ?? "source"} onClose={() => { if (!busy || !draft) closeImport(); }} footer={<>
      <Btn disabled={isBusy && Boolean(draft)} onClick={closeImport}>Cancel</Btn>
      {draft && <Btn variant="primary" loading={isBusy} disabled={!selected.length || isBusy} onClick={() => void run("Loading brands…", () => load(draft))}>Load {selected.length} {selected.length === 1 ? "brand" : "brands"}</Btn>}
    </>}>
      {errorNotice}
      <Progress busy={busy} />
      {draft ? <div className="space-y-3">
        <p className="break-words text-sm text-text-secondary">{draft.source.label}{draft.source.commit ? ` · ${draft.source.commit.slice(0, 12)}` : ""}. Existing versions stay available.</p>
        {draft.preview.brands.map(kit => <div key={kit.key} className="rounded-lg border border-border-muted p-3">
          <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={selected.includes(kit.key)} disabled={isBusy} onChange={event => setSelected(current => event.target.checked ? [...current, kit.key] : current.filter(key => key !== kit.key))} /><BrandSwatches colors={kit.colors} /><span className="min-w-0 break-words">{kit.name} · {kit.version} · {kit.fileCount} files</span></label>
          {kit.warnings.map(warning => <p key={warning} className="mt-1 break-words text-xs text-text-muted">{warning}</p>)}
        </div>)}
        <Btn disabled={isBusy} onClick={() => void run("Opening…", changeSource)}>Choose another source</Btn>
      </div> : <div className="space-y-5">
        <label className="block space-y-2 text-sm"><span className="flex items-center gap-2 font-medium"><Upload className="h-4 w-4" /> Upload a ZIP</span>
          <input type="file" accept=".zip,application/zip" disabled={isBusy} className="block min-h-11 w-full min-w-0 text-base" onChange={event => { const file = event.target.files?.[0]; event.currentTarget.value = ""; if (file) void run("Uploading the ZIP…", () => previewSource(uploadSource(file))); }} />
          <span className="block text-xs text-text-muted">A brand pack, a zipped brand folder, or a library of several packs. Maximum {MAX_PACK_MIB} MiB.</span>
        </label>
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); void run("Downloading the repository from GitHub…", () => previewSource(githubSource(repository.trim(), revision.trim() || undefined))); }}>
          <Field label="Public GitHub repository" value={repository} onChange={setRepository} placeholder="https://github.com/your-team/brandkits" disabled={isBusy} required />
          <Field label="Branch, tag or commit (optional)" value={revision} onChange={setRevision} placeholder="Default branch" disabled={isBusy} />
          <p className="text-xs text-text-muted">The repository may contain one brand folder, several folders, or a catalog with pack ZIPs. Its snapshot must be at most {MAX_PACK_MIB} MiB. Add more repositories by repeating this step.</p>
          <Btn type="submit" icon={<GitBranch className="h-4 w-4" />} loading={isBusy} disabled={!repository.trim() || isBusy}>Preview repository</Btn>
        </form>
      </div>}
    </Modal>}

    {detail && detailData && <Modal title={detail.title} onClose={() => setDetail(null)} footer={<>
      {detailData.reference && <Btn icon={<Download className="h-4 w-4" />} disabled={isBusy} onClick={() => void run("Downloading…", () => download(detailData.reference!.archive.fileId, detailData.reference!.archive.name))}>Download ZIP</Btn>}
      <Btn onClick={() => setDetail(null)}>Done</Btn>
    </>}>
      {errorNotice}
      <Progress busy={busy} />
      <p className="break-words text-sm text-text-secondary">{detailData.version} · {detailData.source.label} · {detailData.sha256.slice(0, 12)}</p>
      {detailData.warnings.map(warning => <p key={warning} className="mt-2 break-words text-xs text-text-secondary">{warning}</p>)}
      <Field label="Find files" value={filter} onChange={setFilter} placeholder="USE.md, logo, font, identity…" className="mt-4" />
      <div className="mt-3 divide-y divide-border-muted">{(detailData.reference?.files ?? []).filter(file => file.path.toLowerCase().includes(filter.toLowerCase())).map(file => <div key={file.path} className="flex min-w-0 items-center gap-2 py-2">
        <span className="min-w-0 flex-1 break-words text-xs">{file.path}</span>
        <Btn aria-label={`Download ${file.path}`} tooltip={`Download ${file.path}`} disabled={isBusy} onClick={() => void run("Downloading…", () => download(file.fileId, file.path.split("/").pop() || "file"))}><Download className="h-4 w-4" /></Btn>
      </div>)}</div>
    </Modal>}
  </PluginPage>;
}
