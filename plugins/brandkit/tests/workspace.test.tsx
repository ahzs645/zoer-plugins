import { describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Zoer supplies @zoer/plugin-ui/* at runtime; plain stand-ins render their children here.
// bun's mock.module is global to the test process, so the stand-ins cover what other plugins' tests use too.
const pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
mock.module("@zoer/plugin-ui/button", () => ({ default: ({ children }: { children?: ReactNode }) => <button>{children}</button> }));
mock.module("@zoer/plugin-ui/controls", () => ({
  ActionMenu: ({ label }: { label: string }) => <span>{label}</span>,
  Field: ({ label }: { label: string }) => <label>{label}</label>,
  InlineAlert: ({ error }: { error: unknown }) => <p role="alert">{String(error)}</p>,
  Modal: ({ title, children }: { title: string; children?: ReactNode }) => <dialog><h2>{title}</h2>{children}</dialog>,
  Section: ({ title, description, action, children }: { title?: ReactNode; description?: ReactNode; action?: ReactNode; children?: ReactNode }) => <section><h2>{title}</h2>{description}{action}{children}</section>,
  StatusBadge: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  useDialogs: () => ({ confirm: async () => true }),
  CheckboxField: ({ label }: { label: string }) => <label>{label}</label>,
  Select: ({ children }: { children?: ReactNode }) => <select>{children}</select>,
  PageTabs: ({ tabs }: { tabs: readonly { label: string }[] }) => <nav>{tabs.map(tab => tab.label).join(" ")}</nav>,
  DialogProvider: pass, PageBody: pass,
  selectClass: () => "", fieldLabelClass: "",
}));
mock.module("@zoer/plugin-ui/workspace", () => ({
  PluginPage: ({ title, tabs, primary, children }: { title: string; tabs?: ReactNode; primary?: ReactNode; children: ReactNode }) => <main><h1>{title}</h1>{tabs}{primary}{children}</main>,
}));
const { default: Workspace, libraryKey, suppliedKey } = await import("../src/native/Workspace");

const never = () => new Promise<never>(() => {});
const bridge = new Proxy({}, { get: () => never });
const key = "a".repeat(64);
const brand = { id: key, kind: "brand", title: "First Form", hash: "", updated_at: "", data: {
  key, id: "firstform", name: "First Form", version: "1.0", root: "", sha256: "b".repeat(64), fileCount: 3, bytes: 2048, warnings: ["Shared brandkit library font unavailable"],
  source: { kind: "github", label: "team/brands", repository: "https://github.com/team/brands", ref: "main", commit: "c".repeat(40) }, importedAt: "2026-12-04T00:00:00.000Z", colors: ["#112233"],
  reference: { description: "1.0 · team/brands", context: {}, files: [{ path: "brand.json", fileId: "f1" }], archive: { fileId: "z", name: "firstform.zip" } },
} };

function render(seed: (client: QueryClient) => void) {
  const client = new QueryClient();
  seed(client);
  return renderToStaticMarkup(<QueryClientProvider client={client}><Workspace bridge={bridge as never} /></QueryClientProvider>);
}

describe("workspace screen", () => {
  test("an empty library explains how to add brands and shows no supplied packs", () => {
    const html = render(client => { client.setQueryData(libraryKey, { revision: 1, brands: [], importing: [], pending: [] }); client.setQueryData(suppliedKey, []); });
    expect(html).toContain("No brands loaded yet");
    expect(html).not.toContain("Supplied packs");
    expect(html).not.toContain("Brands to move");
  });
  test("loaded brands, supplied packs, brands to move and interrupted imports", () => {
    const html = render(client => {
      client.setQueryData(libraryKey, { revision: 1, brands: [brand],
        pending: [{ id: "d".repeat(64), kind: "brand-pending", title: "Old Brand", hash: "", updated_at: "", data: { fileId: "o", source: { kind: "upload", label: "old.zip" }, importedAt: "2026-01-01T00:00:00.000Z", version: "3.1" } }],
        importing: [{ id: "e".repeat(64), kind: "brand-importing", title: "Half Done", hash: "", updated_at: "", data: { name: "Half Done" } }] });
      client.setQueryData(suppliedKey, [{ id: "supplied", name: "Supplied Brand", path: "packs/supplied.zip", sha256: "f".repeat(64), bytes: 1024, brandVersion: "2.0", entry: {} }]);
    });
    expect(html).toContain("First Form");
    expect(html).toContain("1.0 · team/brands · 3 files");
    expect(html).toContain("main · commit cccccccccccc");
    expect(html).toContain("1 shared library dependencies or asset notes");
    expect(html).toContain("Finish moving 1 brand");
    expect(html).toContain("Old Brand");
    expect(html).toContain("Interrupted imports");
    expect(html).toContain("Half Done");
    expect(html).toContain("Supplied Brand");
    expect(html).toContain("Version 2.0");
    expect(html).toContain("background-color:#112233");
  });
});
