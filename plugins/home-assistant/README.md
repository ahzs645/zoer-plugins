# Home Assistant

Connect your Home Assistant to Zoer. The workspace shows live entity states and available updates, turns lights, switches, input booleans and automations on or off, and installs supported updates after you review them. Chats reach the same actions when you reference `@plugin:home-assistant`.

Zoer stores the connection as a plugin endpoint: the Home Assistant address plus a long-lived access token, kept in Zoer's encrypted host-only secret store. The workspace and the workers never see the token; Zoer adds `Authorization: Bearer <token>` to each permitted request. The token is excluded from computer environments, action output and chats.

## How it works

- **Connection**: one endpoint of alias `home` (`requiredEndpoints` in `manifest.json`), with `localNetwork: true`, `pathPrefix` `/api/` and `keyScheme: "bearer"`. **Connect** passes the frontend address and the token to Zoer (`endpoints.add`). Zoer stores nothing until a keyed `GET /api/config` answers. **Test connection** (`endpoints.test`) probes it again, **Replace token** (`endpoints.rotateKey`) probes the new token and keeps the old one if that fails, and **Disconnect** (`endpoints.remove`) deletes the stored token. Zoer asks you to confirm replacing and disconnecting. Disconnecting leaves your devices and automations running; revoke the token in Home Assistant to invalidate other copies.
- **Routes**: the endpoint allows only `GET config`, `GET states`, `GET states/{name}`, `GET services` (all read) and `POST services/{slug}/{slug}` (external write). Zoer refuses any other path or method, and refuses a service call from the read action.
- **Actions** run in an isolated worker (`src/home.ts`, built to `worker/home.js`) through `runWorker()`'s `context.network.fetch`. The manifest's `networkAllowlist` is empty, so the worker can reach only your `home` endpoint.
  - `home.inspect` (read, no approval) reads config, states and services. It returns the version, the sanitized entities (ID, state, last update and only these attributes: friendly name, unit, device class, supported features, installed and latest version, in progress, auto update and title), the update entities, entity and unavailable counts, the integrations of interest (`zha`, `mqtt`, `lutron_caseta`, `smlight`, `zwave_js`, `hassio`), the service names and a limitations note. Optional `query` filters by entity ID or friendly name. It returns at most 200 entities unless `limit` (up to 5000) says otherwise; `matchedEntities` and `truncated` report what was left out.
  - `home.switch` (external write, approval always): `{ entityId, operation: "turn_on" | "turn_off" }` for `light`, `switch`, `input_boolean` and `automation` entities.
  - `home.update.install` (external write, approval always): `{ entityId, expectedVersion, backup? }` for `update` entities.

  Before writing, both write actions re-read the entity and the service list. They refuse when the entity is missing, `unknown` or `unavailable`, or when Home Assistant does not expose the service. An install also requires the update to be `on`, not in progress and offering exactly `expectedVersion`, with the INSTALL feature (bit 1). It sends `version` only with SPECIFIC_VERSION (bit 2), and requesting a backup requires BACKUP (bit 8). Each write sends one service call and is never retried. Success means only that Home Assistant accepted the call. Refresh to verify the new state or installed version, because acceptance does not mean an update has finished.
- **Workspace**: a native workspace (`src/native`, built to `native/index.js` and `native/style.css`) using Zoer's shared controls. It reads Home Assistant when it opens and when you press Refresh. Each read is one worker run, which takes about 20 seconds on the Kubernetes runner, so the workspace shows progress while it runs. On/off buttons and **Review update…** open Zoer's approval card. The page shows whether a run is waiting for your approval or sending to Home Assistant.

## Network rules

- The address may be plain `http://` with a port, such as `http://homeassistant.local:8123`, because the endpoint declares `localNetwork`. Plain HTTP reaches only private LAN addresses: Zoer resolves the host when you connect and on every request, and refuses it unless every address is private. Loopback, link-local and cloud metadata addresses are always refused.
- HTTPS addresses may carry a port and may reach public hosts. Use HTTPS for a Home Assistant outside your LAN. Over plain HTTP the token crosses your LAN unencrypted.
- Requests keep the endpoint's own scheme and port. Zoer does not follow redirects, so enter the final frontend address without `/api`.
- The address must resolve from the Zoer server. `.local` (mDNS) names that work on your laptop often do not resolve inside Kubernetes. Use the LAN IP address or a DNS name the server can resolve.

## Chats

The host's dedicated chat tools (`inspect_home_assistant`, `plan_home_assistant_change`, `apply_home_assistant_change`) are gone. A chat that references `@plugin:home-assistant` uses Zoer's generic plugin-action tools (`zoer_get_plugin_actions`, `zoer_plan_plugin_action`, `zoer_run_plugin_action`, `zoer_get_plugin_run`). Starting an action needs a named Full-access chat, and each write still waits for your approval in Zoer. Zoer adds the plugin's description to the chat, so the manifest `description` carries short guidance: inspect first, change only what you asked for, never ask for the token, and inspect again after a write without retrying it. The action descriptions repeat the rules that apply to each action.

## What moved from Zoer

Zoer used to ship Home Assistant as host code: `backend/src/home-assistant.ts`, its routes and chat tools, and the `HomeAssistantManager` screen. This plugin replaces them:

| Before (host) | Now (plugin) |
|---|---|
| One connection in `DATA_DIR/home-assistant-connection.json`, token in secret `ZOER_HOST_HOME_ASSISTANT_*` | One endpoint of alias `home`; token in Zoer's endpoint secret store |
| Host transport with LAN rules, DNS pinning and no redirects | Zoer's generic endpoint broker with `localNetwork` (same rules) |
| `GET /overview`, chat `inspect_home_assistant` | `home.inspect` |
| Five-minute, single-use, in-memory plans (`/plans`, `/plans/:id/apply`) and Full-access chat apply | Zoer's own action approval and run review for `home.switch` and `home.update.install` |
| Host audit entries `home_assistant.*` | Zoer's plugin run history and network audit |

**Migration**: an administrator runs the Zoer data migration `home-assistant.endpoint` once after installing this plugin (`POST /api/admin/data-migrations/home-assistant.endpoint`; body `{"apply": true}` writes, any other body is a dry run). It copies the saved address and token into an endpoint of this plugin with alias `home` and ID `ha_<revision>`, and leaves the old file and secret in place. Nothing is sent to Home Assistant during the migration; the migrated connection appears as connected, and **Test connection** probes it. A connection you disconnect later is not brought back.

## Setup

1. Install **Home Assistant** from this repository's GitHub Release (`home-assistant-v<version>`) or push a development build (`bun run plugin home-assistant dev --zoer https://YOUR_ZOER --enable`). Enable it in Extensions and review the permissions: one local-network endpoint alias (`home`), three actions with network egress and a native workspace.
2. In Home Assistant, open your profile's **Security** tab and create a long-lived access token. Enter it only in Zoer's password field, never in chat, repository files or command arguments.
3. In Zoer, open **Home Assistant → Connect Home Assistant**, enter the frontend address and the token, and select **Verify and save**.

## Limitations

- Entity states are not a physical-device registry or a coordinator backup. Automation and dashboard editing, history charts and Zigbee coordinator migration are not automated. A replacement Zigbee coordinator needs the ZHA or Zigbee2MQTT backup and restore procedure, and it does not replace a Lutron Caséta hub.
- Zoer keeps the whole `/api/config` probe answer as the endpoint's status. That answer includes the home's configured location. The workspace reads only `version` from it.
- Based on the official [Home Assistant REST API](https://developers.home-assistant.io/docs/api/rest/) and [update entity features](https://developers.home-assistant.io/docs/core/entity/update/).
