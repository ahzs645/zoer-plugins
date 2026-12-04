import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import Btn from "@zoer/plugin-ui/button";
import { CheckboxField, InlineAlert, Modal, PageTabs, Select, StatusBadge, controlClass, fieldLabelClass, selectClass } from "@zoer/plugin-ui/controls";
import { PluginPage } from "@zoer/plugin-ui/workspace";
import type { PluginEndpoint } from "@zoer/api-types";
import type { Bridge } from "./bridge";
import { CANCELLABLE, MODELS, PAIRING_KEY, brokerOrigin, jobStatus, queuedLabel, segmentsLabel, settingsInput, workerConnected, type Job, type Settings, type State } from "../model";

const SECTIONS = [{ id: "queue", label: "Queue" }, { id: "setup", label: "Setup" }] as const;
type Tab = (typeof SECTIONS)[number]["id"];
const KEY = ["meeting-transcription"] as const;

/** The host's card surface (components/ui/Section), which @zoer/plugin-ui does not type yet. */
function Section({ title, count, description, children }: { title: string; count?: number; description?: string; children?: ReactNode }) {
  return <section className="min-w-0 overflow-hidden rounded-lg border border-border-default bg-surface-primary">
    <div className="flex min-h-10 items-start justify-between gap-3 px-3 pt-3 sm:px-4">
      <div className="min-w-0">
        <h2 className="flex items-center gap-1.5 text-[14px] font-semibold text-text-heading"><span className="truncate">{title}</span>{count != null && count > 0 && <span className="text-[12px] font-normal text-text-secondary">{count}</span>}</h2>
        {description && <p className="mt-0.5 text-[13px] leading-5 text-text-secondary">{description}</p>}
      </div>
    </div>
    {children != null && <div className="px-3 pb-3 pt-2 sm:px-4 sm:pb-4">{children}</div>}
  </section>;
}

function TextInput({ label, value, onChange, type = "text", placeholder, min, max, autoComplete, required }: { label: string; value: string; onChange: (value: string) => void; type?: "text" | "url" | "password" | "number"; placeholder?: string; min?: number; max?: number; autoComplete?: string; required?: boolean }) {
  return <label className={`block ${fieldLabelClass}`}>{label}
    <input className={controlClass("default", "mt-1 w-full")} type={type} value={value} placeholder={placeholder} min={min} max={max} autoComplete={autoComplete} required={required} onChange={event => onChange(event.target.value)} />
  </label>;
}

export default function Workspace({ bridge }: { bridge: Bridge }) {
  const client = useQueryClient();
  const inventory = useQuery({ queryKey: [...KEY, "workspaces"], queryFn: () => bridge.listWorkspaces() });
  const [selected, setSelected] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("queue");
  const rows = inventory.data ?? [];
  const connection = rows.find(row => row.id === selected) ?? rows[0];
  // Each refresh is one read run of transcription.status, so poll gently and only while visible.
  const state = useQuery({
    queryKey: [...KEY, connection?.id, connection?.generation, "state"],
    queryFn: () => bridge.readState(connection!),
    enabled: Boolean(connection),
    refetchInterval: connection ? 30_000 : false,
    refetchIntervalInBackground: false,
    retry: false,
  });
  const refresh = () => client.invalidateQueries({ queryKey: KEY });
  async function run(fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await fn(); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Transcription operation failed."); }
    finally { setBusy(false); }
  }
  const connected = workerConnected(state.data);
  const workerStatus = connected ? `WhisperX ${state.data?.connection.capabilities?.version ?? ""} worker connected` : "Waiting for the dedicated worker";
  const queued = state.data?.queued.length ?? 0;
  const jobs = state.data?.recent ?? [];
  // Zoer confirms the removal and deletes the stored key.
  const disconnect = () => void run(async () => { if (connection && await bridge.removeWorkspace(connection.id)) setSelected(""); });
  const picker = rows.length > 1 && <label className={`block ${fieldLabelClass}`}>Workspace
    <Select className={selectClass("default", "mt-1 w-full")} value={connection?.id ?? ""} onChange={event => setSelected(event.target.value)}>{rows.map(row => <option value={row.id} key={row.id}>{row.label}</option>)}</Select>
  </label>;

  return <PluginPage
    title="Meeting transcription"
    actions={rows.length ? [{ label: "Connect another workspace", icon: <Plus className="h-4 w-4" />, onClick: () => setAdding(true) }] : undefined}
    primary={!rows.length && !inventory.isLoading ? <Btn variant="primary" onClick={() => setAdding(true)}>Connect</Btn> : undefined}
    tabs={rows.length > 0 ? <PageTabs id="meeting-transcription-sections" label="Meeting transcription sections" tabs={SECTIONS} value={tab} onChange={setTab} /> : undefined}
  >
    <div className="space-y-4">
      {(error || inventory.error || state.error) && <InlineAlert error={error || inventory.error || state.error} onDismiss={error ? () => setError("") : undefined} />}
      {inventory.isLoading && <p role="status" className="text-sm text-text-secondary">Loading connections…</p>}
      {!inventory.isLoading && !rows.length && <Section title="Connect Societyer"><p className="text-sm text-text-secondary">Create a processor pairing key on a meeting’s Transcript tab in Societyer, then connect that workspace here. Recordings stay in Microsoft storage; Convex owns the queue and transcript results.</p></Section>}
      {connection && tab === "queue" && <>
        {picker}
        <p className="flex flex-wrap items-center gap-2 text-sm text-text-secondary"><StatusBadge variant="dot" tone={connected ? "success" : "warning"}>{workerStatus}</StatusBadge><span>{queuedLabel(queued)}</span>{state.isFetching && <span role="status">Refreshing…</span>}</p>
        {state.data && <Section title="Queue" count={jobs.length} description="Queue recordings in Societyer’s Transcript tab. Completed results need a meeting editor’s approval before they replace a transcript.">
          {jobs.length ? <ul className="divide-y divide-border-default">{jobs.map(job => <JobRow key={job.id} job={job} busy={busy} onCancel={() => void run(() => bridge.cancelJob(connection, job.id))} />)}</ul> : <p className="text-sm text-text-secondary">No recordings have been queued.</p>}
        </Section>}
      </>}
      {connection && tab === "setup" && <>
        <Section title="Workspace">
          {picker}
          <p className="mt-2 text-sm text-text-secondary">{workerStatus}.</p>
          <p className="mt-1 break-all text-xs text-text-secondary">{connection.origin}/meeting-transcription</p>
          <p className="mt-1 text-xs text-text-secondary">Disconnecting removes Zoer’s saved control connection. Disable or rotate the processor connection in Societyer to also revoke the dedicated worker.</p>
          <div className="mt-2"><Btn variant="ghost" disabled={busy} onClick={disconnect}>Disconnect</Btn></div>
        </Section>
        {state.data && <ProcessorSettings key={connection.id} state={state.data} busy={busy} onSave={settings => void run(() => bridge.saveSettings(connection, settings))} />}
      </>}
      {(!rows.length || tab === "setup") && !inventory.isLoading && <Section title="Worker setup">
        <p className="text-sm text-text-secondary">The WhisperX worker runs separately from Zoer’s web server. Use the same workspace pairing key in its private connection file. It downloads verified recording chunks, processes audio/video locally, and sends timed transcript pages back to Societyer.</p>
        <p className="mt-2 text-sm text-text-secondary">Start with CPU and the small model. Speaker identification needs a Hugging Face token and accepted model terms; manual speaker assignment is available in Societyer. Disabling this plugin hides these controls; disable the Societyer processor connection to stop its worker access.</p>
        <p className="mt-2 text-xs text-text-secondary">Setup: plugins/meeting-transcription/README.md in the zoer-plugins repository.</p>
      </Section>}
    </div>
    {adding && <Connect bridge={bridge} close={() => setAdding(false)} connected={async endpoint => { setSelected(endpoint.id); setTab("queue"); await refresh(); setAdding(false); }} />}
  </PluginPage>;
}

/** Societyer sends opaque IDs and a meeting can have several jobs, so a row names both tails until it sends titles. */
function JobRow({ job, busy, onCancel }: { job: Job; busy: boolean; onCancel: () => void }) {
  const status = jobStatus(job.status);
  return <li className="flex flex-wrap items-start justify-between gap-3 py-3">
    <div className="min-w-0">
      <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-text-heading"><span>Meeting {job.meetingId.slice(-6)}</span><span className="font-normal text-text-secondary">Job {job.id.slice(-6)}</span><StatusBadge tone={status.tone}>{status.label}</StatusBadge></p>
      <p className="text-sm text-text-secondary">{job.phase || "Waiting"}{job.segmentCount > 0 ? ` · ${segmentsLabel(job.segmentCount)}` : ""}</p>
      {job.error && <p className="text-sm text-status-error">{job.error}</p>}
      {job.status === "failed" && <p className="text-sm text-text-secondary">Queue it again from the meeting’s Transcript tab in Societyer.</p>}
      {job.status === "running" && <progress className="mt-2 max-w-full" max={1} value={job.progress ?? 0} aria-label="Transcription progress" />}
    </div>
    {CANCELLABLE.includes(job.status) && <Btn variant="secondary" disabled={busy} onClick={onCancel}>Cancel</Btn>}
  </li>;
}

function Connect({ bridge, close, connected }: { bridge: Bridge; close: () => void; connected: (endpoint: PluginEndpoint) => Promise<void> }) {
  const [name, setName] = useState(""); const [url, setUrl] = useState(""); const [key, setKey] = useState(""); const [allow, setAllow] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState("");
  const submit = async () => {
    setBusy(true); setError("");
    try {
      if (!name.trim() || name.length > 120) throw new Error("Enter a workspace name of at most 120 characters.");
      if (!PAIRING_KEY.test(key)) throw new Error("The processor pairing key is 64 lowercase hexadecimal characters.");
      // Zoer probes the broker's status with this key before it stores anything.
      await connected(await bridge.addWorkspace({ origin: brokerOrigin(url), key, label: name.trim() }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Connection failed."); }
    finally { setBusy(false); }
  };
  return <Modal onClose={close} title="Connect Societyer" fit>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <TextInput label="Workspace name" value={name} onChange={setName} required />
      <TextInput label="Transcription broker endpoint" value={url} onChange={setUrl} type="url" placeholder="https://…workers.dev/meeting-transcription" required />
      <TextInput label="Processor pairing key" value={key} onChange={setKey} type="password" autoComplete="off" required />
      <CheckboxField checked={allow} onChange={setAllow} label="Allow processing of recordings explicitly queued in this workspace, including private meeting sections." />
      {error && <p role="alert" className="text-sm text-status-error">{error}</p>}
      <Btn type="submit" loading={busy} disabled={!allow || !key || !url || !name}>Connect</Btn>
    </form>
  </Modal>;
}

function ProcessorSettings({ state, busy, onSave }: { state: State; busy: boolean; onSave: (settings: Settings) => void }) {
  const [settings, setSettings] = useState(state.connection.settings);
  const saved = JSON.stringify(state.connection.settings);
  useEffect(() => { setSettings(JSON.parse(saved)); }, [saved]);
  const update = <K extends keyof Settings>(key: K, value: Settings[K]) => setSettings(current => ({ ...current, [key]: value }));
  const capabilities = state.connection.capabilities;
  const optionalCount = (value: string) => value ? Number(value) : undefined;
  return <Section title="Processing defaults">
    <form className="grid grid-cols-1 gap-4 sm:grid-cols-2" onSubmit={event => { event.preventDefault(); onSave(settingsInput(settings)); }}>
      <label className={fieldLabelClass}>Model
        <Select className={selectClass("default", "mt-1 w-full")} value={settings.model} onChange={event => update("model", event.target.value)}>{MODELS.map(model => <option key={model} disabled={Boolean(capabilities?.models && !capabilities.models.includes(model))}>{model}</option>)}</Select>
      </label>
      <TextInput label="Language (auto or language code)" value={settings.language} onChange={value => update("language", value)} />
      <label className={fieldLabelClass}>Device
        <Select className={selectClass("default", "mt-1 w-full")} value={settings.device} onChange={event => update("device", event.target.value as Settings["device"])}><option value="cpu">CPU</option><option value="cuda" disabled={!capabilities?.cuda}>CUDA GPU</option></Select>
      </label>
      <TextInput label="Batch size" type="number" min={1} max={32} value={String(settings.batchSize)} onChange={value => update("batchSize", Number(value))} />
      <div className="sm:col-span-2"><CheckboxField checked={settings.diarize} disabled={!capabilities?.diarization} onChange={value => update("diarize", value)} label="Identify speakers automatically" description="Requires worker setup; at most one hour on this worker." /></div>
      {settings.diarize && <>
        <TextInput label="Minimum speakers (optional)" type="number" min={1} max={32} value={String(settings.minSpeakers ?? "")} onChange={value => update("minSpeakers", optionalCount(value))} />
        <TextInput label="Maximum speakers (optional)" type="number" min={1} max={32} value={String(settings.maxSpeakers ?? "")} onChange={value => update("maxSpeakers", optionalCount(value))} />
      </>}
      <p className="text-xs text-text-secondary sm:col-span-2">Changes apply to new jobs. Queued jobs keep the settings selected when they were submitted. Zoer asks you to approve each change before it is sent to Societyer.</p>
      <div><Btn type="submit" loading={busy}>Save defaults</Btn></div>
    </form>
  </Section>;
}
