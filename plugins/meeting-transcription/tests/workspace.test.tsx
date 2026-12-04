import { describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Zoer supplies @zoer/plugin-ui/* at runtime; plain stand-ins render their children here.
const pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
mock.module("@zoer/plugin-ui/button", () => ({ default: ({ children }: { children: ReactNode }) => <button>{children}</button> }));
mock.module("@zoer/plugin-ui/controls", () => ({
  CheckboxField: ({ label }: { label: string }) => <label>{label}</label>,
  Field: ({ label }: { label: string }) => <label>{label}</label>,
  Section: ({ title, description, children }: { title?: ReactNode; description?: ReactNode; children?: ReactNode }) => <section><h2>{title}</h2>{description}{children}</section>,
  InlineAlert: ({ error }: { error: unknown }) => <p role="alert">{String(error)}</p>,
  Modal: pass, Select: ({ children }: { children?: ReactNode }) => <select>{children}</select>,
  PageTabs: ({ tabs }: { tabs: readonly { label: string }[] }) => <nav>{tabs.map(tab => tab.label).join(" ")}</nav>,
  StatusBadge: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  selectClass: () => "", fieldLabelClass: "",
}));
mock.module("@zoer/plugin-ui/workspace", () => ({
  PluginPage: ({ title, tabs, primary, children }: { title: string; tabs?: ReactNode; primary?: ReactNode; children: ReactNode }) => <main><h1>{title}</h1>{tabs}{primary}{children}</main>,
}));
const { default: Workspace } = await import("../src/native/Workspace");

const endpoint = { id: "ep_1", alias: "workspace", origin: "https://b.a.workers.dev", label: "Board", generation: "gen-1", testedAt: null, createdAt: "2026-01-01T00:00:00Z" };
const never = () => new Promise<never>(() => {});
const bridge = { listWorkspaces: never, readState: never, addWorkspace: never, removeWorkspace: never, saveSettings: never, cancelJob: never };

function render(seed: (client: QueryClient) => void) {
  const client = new QueryClient();
  seed(client);
  return renderToStaticMarkup(<QueryClientProvider client={client}><Workspace bridge={bridge as never} /></QueryClientProvider>);
}

describe("workspace screen", () => {
  test("with no connection it explains how to connect", () => {
    const html = render(client => client.setQueryData(["meeting-transcription", "workspaces"], []));
    expect(html).toContain("Connect Societyer");
    expect(html).toContain("Worker setup");
    expect(html).not.toContain("Queue Setup");
  });

  test("a connected workspace shows the worker, the queue and cancellable jobs", () => {
    const state = {
      connection: { name: "Board", enabled: true, heartbeatAt: Date.now(), settings: { model: "small", language: "auto", device: "cpu", batchSize: 4, diarize: false }, capabilities: { version: "3.8.6" } },
      queued: [{ id: "job_000001", meetingId: "meet_abcdef", status: "queued", phase: "", progress: null, segmentCount: 0 }],
      running: [],
      recent: [{ id: "job_000001", meetingId: "meet_abcdef", status: "queued", phase: "", progress: null, segmentCount: 0 }, { id: "job_000002", meetingId: "meet_abcdef", status: "failed", phase: "Decoding", progress: null, segmentCount: 2, error: "No speech" }],
    };
    const html = render(client => {
      client.setQueryData(["meeting-transcription", "workspaces"], [endpoint]);
      client.setQueryData(["meeting-transcription", "ep_1", "gen-1", "state"], state);
    });
    expect(html).toContain("Queue Setup");
    expect(html).toContain("WhisperX 3.8.6 worker connected");
    expect(html).toContain("1 recording queued");
    expect(html).toContain("Meeting abcdef");
    expect(html).toContain("Decoding · 2 segments");
    expect(html).toContain("Queue it again from the meeting’s Transcript tab in Societyer.");
    expect(html.match(/>Cancel</g)).toHaveLength(1);
  });
});
