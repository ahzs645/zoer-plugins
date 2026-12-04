/** Shapes and rules shared by the workspace UI and the worker. No host imports. */
export const ENDPOINT_ALIAS = "workspace";
/** The broker serves every operation at this one path of the workspace's endpoint origin. */
export const BROKER_PATH = "/meeting-transcription";
export const MODELS = ["tiny", "base", "small", "medium", "large-v3", "large-v3-turbo"] as const;

export type Settings = { model: string; language: string; device: "cpu" | "cuda"; batchSize: number; diarize: boolean; minSpeakers?: number; maxSpeakers?: number };
export type Job = { id: string; meetingId: string; status: string; phase: string; progress: number | null; segmentCount: number; error?: string };
export type Capabilities = { cuda?: boolean; diarization?: boolean; version?: string; models?: string[] };
export type State = {
  connection: { name: string; enabled: boolean; settings: Settings; heartbeatAt: number | null; capabilities: Capabilities | null };
  queued: Job[];
  running: Job[];
  recent: Job[];
};

export type Tone = "success" | "warning" | "error" | "neutral";
export const JOB_STATUS: Record<string, { label: string; tone: Tone }> = {
  applied: { label: "Applied", tone: "success" }, ready: { label: "Ready for approval", tone: "warning" }, failed: { label: "Failed", tone: "error" },
  queued: { label: "Queued", tone: "neutral" }, running: { label: "Running", tone: "neutral" }, cancelled: { label: "Cancelled", tone: "neutral" },
};
export const CANCELLABLE = ["queued", "running", "ready"];

export function jobStatus(status: string) {
  return JOB_STATUS[status] ?? { label: status.charAt(0).toUpperCase() + status.slice(1), tone: "neutral" as const };
}

/** A heartbeat within two minutes means the dedicated worker is running. */
export function workerConnected(state: State | undefined, now = Date.now()) {
  const heartbeat = state?.connection.heartbeatAt;
  return Boolean(heartbeat && now - heartbeat < 120_000);
}

export const queuedLabel = (count: number) => count === 1 ? "1 recording queued" : `${count} recordings queued`;
export const segmentsLabel = (count: number) => count === 1 ? "1 segment" : `${count.toLocaleString()} segments`;

/**
 * The broker URL Societyer shows in processor settings, `https://NAME.ACCOUNT.workers.dev/meeting-transcription`,
 * reduced to the endpoint origin Zoer stores. Same rule as the processor's private config.
 */
export function brokerOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error("Enter the Societyer transcription endpoint URL."); }
  if (url.protocol !== "https:" || !/^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(url.hostname) || url.port || url.username || url.password || url.search || url.hash || url.pathname !== BROKER_PATH) {
    throw new Error("Use the HTTPS workers.dev transcription endpoint shown in Societyer processor settings.");
  }
  return url.origin;
}

export const PAIRING_KEY = /^[a-f0-9]{64}$/;

/** The settings fields the action accepts (its inputSchema has no other properties). */
export function settingsInput(settings: Settings): Settings {
  const { model, language, device, batchSize, diarize, minSpeakers, maxSpeakers } = settings;
  return {
    model, language: language.trim() || "auto", device, batchSize, diarize,
    ...(diarize && minSpeakers !== undefined ? { minSpeakers } : {}),
    ...(diarize && maxSpeakers !== undefined ? { maxSpeakers } : {}),
  };
}
