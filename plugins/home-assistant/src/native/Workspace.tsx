import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Home, KeyRound, PlugZap, RefreshCw, Unplug } from "lucide-react";
import Btn from "@zoer/plugin-ui/button";
import { CheckboxField, EmptyState, Field, InlineAlert, Modal, PageTabs, SearchInput, Section, Stat, StatGrid, StatusBadge } from "@zoer/plugin-ui/controls";
import { PluginPage, useResourceSelection } from "@zoer/plugin-ui/workspace";
import type { PluginEndpoint } from "@zoer/api-types";
import type { Bridge, RunPhase } from "./bridge";
import {
  DEFAULT_ENTITY_LIMIT, changeSummary, entityName, homeAssistantOrigin, installable, matchesQuery, supportsBackup, switchOperation, validToken,
  type Entity, type SwitchOperation,
} from "../model";

const TABS = [{ id: "entities", label: "Entities" }, { id: "updates", label: "Updates" }] as const;
type Tab = (typeof TABS)[number]["id"];
const KEY = ["home-assistant"] as const;
const TOKEN_HELP = "https://www.home-assistant.io/docs/authentication/#your-account-profile";
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Home Assistant request failed.";
const savedVersion = (endpoint: PluginEndpoint) => {
  const version = (endpoint.status as { version?: unknown } | undefined)?.version;
  return typeof version === "string" ? version : "";
};

/** A write in progress: which entity, and whether it waits for approval or is being sent. */
type Pending = { entityId: string; phase: RunPhase };
type Review = { entity: Entity; backup: boolean };

export default function Workspace({ bridge }: { bridge: Bridge }) {
  const client = useQueryClient();
  const connection = useQuery({ queryKey: [...KEY, "connection"], queryFn: () => bridge.connection() });
  const endpoint = connection.data ?? null;
  const [readPhase, setReadPhase] = useState<RunPhase>("waiting");
  // Each refresh is one isolated worker run (about 20 seconds on Kubernetes), so it runs on open and on request only.
  const overview = useQuery({
    queryKey: [...KEY, endpoint?.id, endpoint?.generation, "overview"],
    queryFn: () => { setReadPhase("waiting"); return bridge.inspect(endpoint!, setReadPhase); },
    enabled: Boolean(endpoint),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const [tab, setTab] = useResourceSelection<Tab>("tab", "entities", ["entities", "updates"]);
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<"connect" | "token" | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refreshConnection = () => client.invalidateQueries({ queryKey: [...KEY, "connection"] });
  const refreshOverview = () => client.invalidateQueries({ queryKey: [...KEY, endpoint?.id, endpoint?.generation, "overview"] });
  async function run(fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try { await fn(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); setPending(null); }
  }
  const switchEntity = (entity: Entity, operation: SwitchOperation) => void run(async () => {
    setPending({ entityId: entity.entityId, phase: "waiting" });
    const result = await bridge.switchEntity(endpoint!, entity.entityId, operation, phase => setPending({ entityId: entity.entityId, phase }));
    setNotice(result.message);
    await refreshOverview();
  });
  const install = ({ entity, backup }: Review) => void run(async () => {
    setReview(null);
    setPending({ entityId: entity.entityId, phase: "waiting" });
    const result = await bridge.installUpdate(endpoint!, { entityId: entity.entityId, expectedVersion: String(entity.attributes.latest_version ?? ""), backup },
      phase => setPending({ entityId: entity.entityId, phase }));
    setNotice(result.message);
    await refreshOverview();
  });
  const test = () => void run(async () => {
    const tested = await bridge.test(endpoint!);
    setNotice(`Connection works${savedVersion(tested) ? `: Home Assistant ${savedVersion(tested)}` : ""}.`);
    await refreshConnection();
  });
  // Zoer confirms the removal and deletes the stored token.
  const disconnect = () => void run(async () => {
    if (await bridge.disconnect(endpoint!)) {
      setNotice("Disconnected. Your Home Assistant devices are unchanged.");
      await refreshConnection();
    }
  });

  const data = overview.data;
  const version = data?.version || (endpoint ? savedVersion(endpoint) : "");
  const rows = (tab === "updates" ? data?.updates ?? [] : data?.entities ?? []).filter(entity => matchesQuery(entity, query));
  const stats = data ? [["Entities", data.entityCount], ["Unavailable", data.unavailableCount], ["Available updates", data.updates.filter(e => e.state === "on").length]] as const : [];
  const progress = pending
    ? pending.phase === "waiting" ? "Waiting for your approval in Zoer…" : "Sending to Home Assistant…"
    : overview.isFetching ? readPhase === "waiting" ? "Starting a Home Assistant read…" : "Reading Home Assistant… this takes about 20 seconds." : "";

  return <PluginPage
    title="Home Assistant"
    width="wide"
    actions={endpoint ? [
      { label: "Refresh", iconOnly: true, icon: <RefreshCw className="h-4 w-4" />, disabled: busy || overview.isFetching, onClick: () => void refreshOverview() },
      { label: "Open Home Assistant", icon: <ExternalLink className="h-4 w-4" />, onClick: () => window.open(endpoint.origin, "_blank", "noopener,noreferrer") },
      { label: "Test connection", icon: <PlugZap className="h-4 w-4" />, disabled: busy, onClick: test },
      { label: "Replace token", icon: <KeyRound className="h-4 w-4" />, disabled: busy, onClick: () => { setError(""); setDialog("token"); } },
      { label: "Disconnect", icon: <Unplug className="h-4 w-4" />, tone: "danger", disabled: busy, onClick: disconnect },
    ] : undefined}
    tabs={endpoint ? <PageTabs id="home-assistant-sections" label="Home Assistant data" tabs={TABS} value={tab} onChange={setTab} /> : undefined}
  >
    <div className="space-y-4">
      {(error || connection.error) && <InlineAlert error={error || connection.error} onDismiss={error ? () => setError("") : undefined} />}
      {notice && <p role="status" className="text-sm text-text-secondary">{notice}</p>}
      {connection.isLoading ? <p role="status" className="text-sm text-text-secondary">Loading…</p>
        : !endpoint ? <EmptyState icon={<Home />} title="Not connected yet" description="See devices, sensor readings and updates in Zoer."
          action={<Btn variant="primary" onClick={() => { setError(""); setDialog("connect"); }}>Connect Home Assistant</Btn>} />
        : <>
          <div className="flex flex-wrap items-center gap-2 text-sm text-text-secondary">
            <StatusBadge tone="success">Connected</StatusBadge>
            <span className="min-w-0 break-all">{endpoint.origin}{version ? ` · Home Assistant ${version}` : ""}</span>
          </div>
          {progress && <div role="status" className="space-y-1 text-sm text-text-secondary"><p>{progress}</p><progress className="h-1 w-full max-w-sm" aria-label={progress} /></div>}
          {overview.error && <InlineAlert error={overview.error} title="Live data is unavailable" onRetry={() => void refreshOverview()} retrying={overview.isFetching} />}
          {data && stats.some(([, value]) => value > 0) && <StatGrid columns={3}>{stats.map(([label, value]) => <Stat key={label} label={label} value={value.toLocaleString()} />)}</StatGrid>}
          {data && <>
            <div className="flex items-center gap-2">
              <SearchInput className="max-w-sm" value={query} onChange={setQuery} placeholder="Search name or entity ID" />
              <span className="ml-auto shrink-0 text-xs text-text-secondary">{rows.length.toLocaleString()} {tab === "updates" ? "updates" : "entities"}</span>
            </div>
            {!rows.length ? <EmptyState icon={<Home />} title={query ? "No matches" : tab === "updates" ? "No updates" : "No entities"} />
              : <Section flush><ul className="divide-y divide-border-default">{rows.slice(0, DEFAULT_ENTITY_LIMIT).map(entity => <EntityRow key={entity.entityId} entity={entity} services={data.services} busy={busy}
                pending={pending?.entityId === entity.entityId}
                onSwitch={operation => switchEntity(entity, operation)}
                onReview={() => setReview({ entity, backup: supportsBackup(entity) })} />)}</ul></Section>}
            {rows.length > DEFAULT_ENTITY_LIMIT && <p className="text-xs text-text-secondary">Showing {DEFAULT_ENTITY_LIMIT} of {rows.length.toLocaleString()}. Narrow the search to see more.</p>}
            {data.truncated && tab === "entities" && !query && <p className="text-xs text-text-secondary">Home Assistant has {data.entityCount.toLocaleString()} entities; Zoer read the first {data.entities.length.toLocaleString()}.</p>}
            <p className="text-xs text-text-secondary">Checked {new Date(data.checkedAt).toLocaleString()}. {data.limitations}</p>
          </>}
        </>}
    </div>
    {dialog === "connect" && <ConnectDialog bridge={bridge} close={() => setDialog(null)} connected={async () => { setDialog(null); setNotice("Connected."); await refreshConnection(); }} />}
    {dialog === "token" && endpoint && <TokenDialog bridge={bridge} endpoint={endpoint} close={() => setDialog(null)} replaced={async () => { setDialog(null); setNotice("Token replaced."); await refreshConnection(); }} />}
    {review && <ReviewDialog review={review} onChange={setReview} close={() => setReview(null)} confirm={() => install(review)} />}
  </PluginPage>;
}

function EntityRow({ entity, services, busy, pending, onSwitch, onReview }: { entity: Entity; services: readonly string[]; busy: boolean; pending: boolean; onSwitch: (operation: SwitchOperation) => void; onReview: () => void }) {
  const update = entity.entityId.startsWith("update.");
  const operation = switchOperation(entity, services);
  const unit = String(entity.attributes.unit_of_measurement ?? "");
  return <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 sm:px-4">
    <div className="min-w-0 flex-1 basis-48">
      <div className="truncate text-sm font-medium text-text-heading">{entityName(entity)}</div>
      <div className="truncate text-xs text-text-secondary">{update ? `${String(entity.attributes.installed_version ?? "unknown")} → ${String(entity.attributes.latest_version ?? "unknown")}` : entity.entityId}</div>
    </div>
    {entity.state === "unavailable" ? <StatusBadge variant="dot" tone="warning">Unavailable</StatusBadge> : <span className="shrink-0 text-sm tabular-nums text-text-primary">{entity.state}{unit ? ` ${unit}` : ""}</span>}
    {operation && <Btn size="sm" loading={pending} disabled={busy} onClick={() => onSwitch(operation)}>{operation === "turn_off" ? "Turn off…" : "Turn on…"}</Btn>}
    {update && entity.state === "on" && (installable(entity) || entity.attributes.in_progress)
      ? <Btn size="sm" loading={pending} disabled={busy || Boolean(entity.attributes.in_progress)} onClick={onReview}>{entity.attributes.in_progress ? "Updating…" : "Review update…"}</Btn> : null}
  </li>;
}

function ReviewDialog({ review, onChange, close, confirm }: { review: Review; onChange: (review: Review) => void; close: () => void; confirm: () => void }) {
  const { entity, backup } = review;
  const expectedVersion = String(entity.attributes.latest_version ?? "");
  const canBackup = supportsBackup(entity);
  return <Modal title="Review Home Assistant update" mobileSheet onClose={close}
    footer={<><Btn onClick={close}>Cancel</Btn><Btn variant="primary" onClick={confirm}>Request install</Btn></>}>
    <p className="text-sm leading-6 text-text-primary">{changeSummary({ entityId: entity.entityId, operation: "install_update", expectedVersion, backup }, entityName(entity))}</p>
    <p className="mt-2 break-all text-xs text-text-secondary">{entity.entityId} · installed {String(entity.attributes.installed_version ?? "unknown")}</p>
    <div className="mt-3"><CheckboxField checked={backup} disabled={!canBackup} onChange={value => onChange({ ...review, backup: value })}
      label="Request the integration's backup first" description={canBackup ? undefined : "This update cannot create a backup through Home Assistant."} /></div>
    <p className="mt-3 text-xs text-text-secondary">Zoer asks you to approve the install next. Right before sending it, Zoer checks again that the update is still ready at exactly {expectedVersion}. A failed or interrupted install is never retried automatically.</p>
  </Modal>;
}

function ConnectDialog({ bridge, close, connected }: { bridge: Bridge; close: () => void; connected: () => Promise<void> }) {
  const [url, setUrl] = useState(""); const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const submit = async () => {
    setBusy(true); setError("");
    try {
      const origin = homeAssistantOrigin(url);
      // Zoer probes /api/config with this token before it stores anything.
      await bridge.connect({ origin, key: validToken(token), label: `Home Assistant (${new URL(origin).hostname})` });
      setToken("");
      await connected();
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  };
  return <Modal title="Connect Home Assistant" mobileSheet fit onClose={() => { if (!busy) close(); }}
    footer={<><Btn disabled={busy} onClick={close}>Cancel</Btn><Btn type="submit" form="home-assistant-connect" variant="primary" loading={busy} disabled={!url.trim() || !token.trim()}>Verify and save</Btn></>}>
    <form id="home-assistant-connect" className="space-y-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
      <Field label="Home Assistant address" type="url" value={url} onChange={setUrl} placeholder="http://homeassistant.local:8123" required disabled={busy} />
      <Field label="Long-lived access token" type="password" value={token} onChange={setToken} autoComplete="off" required disabled={busy} />
      <p className="text-xs leading-5 text-text-secondary">Use an address the Zoer server can reach. Plain HTTP works only for private LAN addresses; use HTTPS for anything else. <a className="text-accent underline underline-offset-2" href={TOKEN_HELP} target="_blank" rel="noopener noreferrer">How to create a token</a></p>
    </form>
  </Modal>;
}

function TokenDialog({ bridge, endpoint, close, replaced }: { bridge: Bridge; endpoint: PluginEndpoint; close: () => void; replaced: () => Promise<void> }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const submit = async () => {
    setBusy(true); setError("");
    // Zoer confirms, probes /api/config with the new token and keeps the old one if that fails.
    try { await bridge.replaceToken(endpoint, validToken(token)); setToken(""); await replaced(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(false); }
  };
  return <Modal title="Replace access token" mobileSheet fit onClose={() => { if (!busy) close(); }}
    footer={<><Btn disabled={busy} onClick={close}>Cancel</Btn><Btn type="submit" form="home-assistant-token" variant="primary" loading={busy} disabled={!token.trim()}>Verify and replace</Btn></>}>
    <form id="home-assistant-token" className="space-y-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
      <p className="break-all text-sm text-text-secondary">{endpoint.origin}</p>
      <Field label="Replacement access token" type="password" value={token} onChange={setToken} autoComplete="off" required disabled={busy} />
      <p className="text-xs leading-5 text-text-secondary">Revoke the old token in Home Assistant afterwards to invalidate other copies.</p>
    </form>
  </Modal>;
}
