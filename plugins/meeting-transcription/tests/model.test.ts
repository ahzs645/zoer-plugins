import { describe, expect, test } from "bun:test";
import { brokerOrigin, jobStatus, queuedLabel, settingsInput, workerConnected, type State } from "../src/model";

describe("broker URL", () => {
  test("keeps only the origin of Societyer's workers.dev endpoint", () => {
    expect(brokerOrigin(" https://transfer.acme-1.workers.dev/meeting-transcription ")).toBe("https://transfer.acme-1.workers.dev");
  });
  test.each([
    "http://transfer.acme.workers.dev/meeting-transcription",
    "https://transfer.acme.workers.dev/other",
    "https://transfer.acme.workers.dev/meeting-transcription?key=1",
    "https://user:pw@transfer.acme.workers.dev/meeting-transcription",
    "https://transfer.acme.workers.dev:8443/meeting-transcription",
    "https://a.b.acme.workers.dev/meeting-transcription",
    "https://evil.example.org/meeting-transcription",
    "not a url",
  ])("refuses %s", value => expect(() => brokerOrigin(value)).toThrow());
});

describe("display rules", () => {
  test("worker heartbeat within two minutes", () => {
    const state = (heartbeatAt: number | null) => ({ connection: { heartbeatAt } }) as State;
    expect(workerConnected(state(1_000), 100_000)).toBe(true);
    expect(workerConnected(state(1_000), 200_000)).toBe(false);
    expect(workerConnected(state(null))).toBe(false);
  });
  test("labels", () => {
    expect(queuedLabel(1)).toBe("1 recording queued");
    expect(queuedLabel(3)).toBe("3 recordings queued");
    expect(jobStatus("ready")).toEqual({ label: "Ready for approval", tone: "warning" });
    expect(jobStatus("paused")).toEqual({ label: "Paused", tone: "neutral" });
  });
  test("settings input keeps the schema's fields and drops speaker counts without diarization", () => {
    const extra = { model: "small", language: " ", device: "cpu" as const, batchSize: 4, diarize: false, minSpeakers: 2, remoteOnly: true } as never;
    expect(settingsInput(extra)).toEqual({ model: "small", language: "auto", device: "cpu", batchSize: 4, diarize: false });
    expect(settingsInput({ model: "base", language: "en", device: "cpu", batchSize: 2, diarize: true, minSpeakers: 2 })).toEqual({ model: "base", language: "en", device: "cpu", batchSize: 2, diarize: true, minSpeakers: 2 });
  });
});
