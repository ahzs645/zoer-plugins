import { describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Zoer supplies @zoer/plugin-ui/* at runtime; plain stand-ins render their children here.
const pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
mock.module("@zoer/plugin-ui/button", () => ({ default: ({ children }: { children: ReactNode }) => <button>{children}</button> }));
mock.module("@zoer/plugin-ui/controls", () => ({
  CheckboxField: ({ label }: { label: string }) => <label>{label}</label>,
  EmptyState: ({ title, description, action }: { title: string; description?: string; action?: ReactNode }) => <div><h3>{title}</h3>{description}{action}</div>,
  Field: ({ label }: { label: string }) => <label>{label}</label>,
  InlineAlert: ({ error }: { error: unknown }) => <p role="alert">{String(error)}</p>,
  Modal: pass,
  PageTabs: ({ tabs }: { tabs: readonly { label: string }[] }) => <nav>{tabs.map(tab => tab.label).join(" ")}</nav>,
  SearchInput: () => <input />,
  Section: pass,
  Stat: ({ label, value }: { label: string; value: ReactNode }) => <span>{label}: {value}</span>,
  StatGrid: pass,
  StatusBadge: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  // Unused here; `bun run test` runs every plugin's tests in one process, where module mocks are shared.
  Select: ({ children }: { children?: ReactNode }) => <select>{children}</select>,
  selectClass: () => "", fieldLabelClass: "",
}));
mock.module("@zoer/plugin-ui/workspace", () => ({
  PluginPage: ({ title, tabs, actions, children }: { title: string; tabs?: ReactNode; actions?: Array<{ label: string }>; children: ReactNode }) => <main><h1>{title}</h1>{actions?.map(action => <button key={action.label}>{action.label}</button>)}{tabs}{children}</main>,
  useResourceSelection: (_key: string, fallback: string) => [fallback, () => {}],
}));
const { default: Workspace } = await import("../src/native/Workspace");

const endpoint = { id: "ha_1", alias: "home", origin: "http://homeassistant.local:8123", label: "Home Assistant (homeassistant.local)", generation: "gen-1", status: { version: "2026.8.3" }, testedAt: null, createdAt: "2026-01-01T00:00:00Z" };
const never = () => new Promise<never>(() => {});
const bridge = { connection: never, connect: never, test: never, replaceToken: never, disconnect: never, inspect: never, switchEntity: never, installUpdate: never };

function render(seed: (client: QueryClient) => void) {
  const client = new QueryClient();
  seed(client);
  return renderToStaticMarkup(<QueryClientProvider client={client}><Workspace bridge={bridge as never} /></QueryClientProvider>);
}

describe("workspace screen", () => {
  test("without a connection it offers to connect", () => {
    const html = render(client => client.setQueryData(["home-assistant", "connection"], null));
    expect(html).toContain("Not connected yet");
    expect(html).toContain("Connect Home Assistant");
    expect(html).not.toContain("Disconnect");
  });

  test("a migrated connection shows as connected with its saved version while the first read runs", () => {
    const html = render(client => client.setQueryData(["home-assistant", "connection"], endpoint));
    expect(html).toContain("Connected");
    expect(html).toContain("http://homeassistant.local:8123 · Home Assistant 2026.8.3");
    expect(html).toContain("Starting a Home Assistant read…");
    for (const label of ["Refresh", "Open Home Assistant", "Test connection", "Replace token", "Disconnect"]) expect(html).toContain(`>${label}<`);
  });

  test("entities show live state with on/off controls only where the service is exposed", () => {
    const overview = {
      configured: true, endpointId: "ha_1", generation: "gen-1", url: endpoint.origin, label: endpoint.label, version: "2026.9.1", checkedAt: "2026-12-04T00:00:00Z",
      entities: [
        { entityId: "light.desk", state: "off", lastUpdated: "", attributes: { friendly_name: "Desk" } },
        { entityId: "switch.pump", state: "on", lastUpdated: "", attributes: { friendly_name: "Pump" } },
        { entityId: "sensor.temperature", state: "20", lastUpdated: "", attributes: { friendly_name: "Temperature", unit_of_measurement: "°C" } },
        { entityId: "sensor.porch", state: "unavailable", lastUpdated: "", attributes: { friendly_name: "Porch" } },
      ],
      updates: [{ entityId: "update.firmware", state: "on", lastUpdated: "", attributes: { friendly_name: "Firmware", installed_version: "1.0", latest_version: "2.0", supported_features: 11 } }],
      entityCount: 5, unavailableCount: 1, integrations: ["zha"], services: ["light.turn_on", "light.turn_off"], limitations: "Entity states are not a physical-device count.",
      matchedEntities: 4, truncated: false, workspace: "/#/plugin-workspace/home-assistant",
    };
    const html = render(client => {
      client.setQueryData(["home-assistant", "connection"], endpoint);
      client.setQueryData(["home-assistant", "ha_1", "gen-1", "overview"], overview);
    });
    expect(html).toContain("Home Assistant 2026.9.1");
    expect(html).toContain("Entities Updates");
    expect(html).toContain("Available updates: 1");
    expect(html).toContain("Turn on…");
    // switch.turn_off is not exposed, so the pump has no control.
    expect(html.match(/Turn (on|off)…/g)).toHaveLength(1);
    expect(html).toContain("20 °C");
    expect(html).toContain("Unavailable");
    expect(html).toContain("4 entities");
  });
});
