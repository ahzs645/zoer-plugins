# Meeting transcription

A Zoer workspace for Societyer’s transcription queue and settings, with a separate WhisperX processor for audio/video. Societyer/Convex owns all project data; this plugin does not create a project database or a second queue. Zoer stores each Societyer workspace connection as a plugin endpoint: an address plus the pairing key, kept in Zoer’s encrypted host-only secret store. The plugin’s UI and workers never see the key; it is excluded from computer environments and plugin action output.

## How it works

- **Connections** are endpoints of alias `workspace` (`requiredEndpoints` in `manifest.json`). The Connect form passes the broker’s origin (`https://NAME.ACCOUNT.workers.dev`) and the key to Zoer (`endpoints.add`). Zoer only accepts hosts matching `*.*.workers.dev`, stores nothing until a keyed `status` probe answers with `protocol: 1`, and uses the answer’s `connection.id` to tell several Societyer workspaces behind one broker apart. Disconnect is Zoer’s confirmed `endpoints.remove`, which deletes the stored key.
- **Actions** run in an isolated worker (`src/broker.ts`, built to `worker/transcription.js`). Each POSTs `{ "operation", "data" }` to `<origin>/meeting-transcription`; Zoer adds `Authorization: Bearer <key>` host-side and refuses an operation whose effect exceeds the action’s:
  - `transcription.status` (read): queue, worker heartbeat, defaults. The workspace refreshes it every 30 seconds while visible.
  - `transcription.settings` (external write): changes processing defaults. Zoer asks you to approve each change.
  - `transcription.cancel` (external write): cancels one job. Zoer asks you to approve it.
- **Screens** are a native workspace (`src/native`, built to `native/index.js` and `native/style.css`) using Zoer’s shared controls.

`networkAllowlist` lists only `workers.dev` because Zoer currently requires a non-empty allowlist for any `network-egress` action; the plugin makes no request outside its endpoints. Drop the entry once Zoer accepts endpoint-only egress.

## Setup

1. Install **Meeting transcription** from this repository’s GitHub Release (`meeting-transcription-v<version>`) or push a development build (`bun run plugin meeting-transcription dev --zoer https://YOUR_ZOER --enable`), then enable it in Extensions. Review the permissions: one endpoint alias (`workspace`), three actions with network egress, and a native workspace.
2. Upgrading from Zoer’s former built-in workspace: an administrator runs the `meeting-transcription.endpoints` data migration once, which copies the saved connections into endpoints of this plugin (same IDs, names and keys).
3. In Societyer **Meeting → Transcript → Processor settings**, allow queued-recording access, generate a pairing key, and save. Copy the key without placing it in chat, repository files or shell command arguments.
4. In Zoer **Meeting transcription → Connect**, provide the name, HTTPS Cloudflare transcription endpoint, and key. The endpoint must match `https://NAME.ACCOUNT.workers.dev/meeting-transcription`; other URLs, redirects, URL credentials and query tokens are not accepted. Custom broker domains require a reviewed manifest change (`hostPattern`) and the matching processor rule.
5. Install the processor below with the same workspace key. Its heartbeat appears in both applications. Queue a short synthetic spoken recording in Societyer and verify a ready result before processing meeting data.

The Zoer interface displays recent jobs, allows cancellation, and changes defaults. Uploading and explicitly applying/replacing results remain in Societyer. Settings are stored in Convex and snapshotted at enqueue time. It is safe to leave recordings queued while the processor is stopped.

## Dedicated processor (Ubuntu / Python 3.12)

Install ML dependencies on the worker host, not inside Zoer’s web backend or on the developer’s laptop. Run the first block from `plugins/meeting-transcription` in a checkout of this repository. No additional Docker container is required. The provided service runs as the dedicated non-login `zoer-whisperx` user, without sudo or Docker-group access. Its private directory is `/opt/zoer-whisperx` (0700). The commands below assume an Ubuntu operator with sudo.

```sh
sudo apt-get install python3-venv ffmpeg
id -u zoer-whisperx >/dev/null 2>&1 || sudo useradd --system --home-dir /opt/zoer-whisperx/home --shell /usr/sbin/nologin zoer-whisperx
sudo install -d -m 700 -o ubuntu -g ubuntu /opt/zoer-whisperx
python3 -m venv /opt/zoer-whisperx/venv
/opt/zoer-whisperx/venv/bin/pip install --upgrade pip
# CPU wheels avoid installing CUDA libraries on a CPU server.
/opt/zoer-whisperx/venv/bin/pip install torch==2.8.0 torchaudio==2.8.0 torchvision==0.23.0 --index-url https://download.pytorch.org/whl/cpu
/opt/zoer-whisperx/venv/bin/pip install -r processor/requirements.txt
install -m 600 processor/worker.py /opt/zoer-whisperx/worker.py
```

`processor/requirements-cpu.lock` records the exact packages from the tested CPU installation. To reproduce it, pass `--extra-index-url https://download.pytorch.org/whl/cpu -r processor/requirements-cpu.lock` to pip. Pin/test a separate compatible torch/CUDA stack for GPU workers; the CPU service is limited to two cores and 3 GiB memory.

After installation, run `sudo chown -R zoer-whisperx:zoer-whisperx /opt/zoer-whisperx`. Create `/opt/zoer-whisperx/connection.json` with `sudoedit`, then set its owner to `zoer-whisperx:zoer-whisperx` and mode to 0600:

```json
{
  "brokerUrl": "https://NAME.ACCOUNT.workers.dev/meeting-transcription",
  "pairingKey": "PASTE_THE_64_HEX_CHARACTER_WORKSPACE_KEY_PRIVATELY",
  "workerId": "zoer-server-cpu",
  "scratchDir": "/opt/zoer-whisperx/scratch"
}
```

Do not commit or print this file. Never provide Societyer user passwords, Microsoft client secrets, or Graph tokens to the worker. It needs only this narrowly scoped key. The key can read explicitly claimed recordings (including private sections), update processing defaults and report results; it cannot apply a transcript or edit meetings/minutes.

```sh
sudo -u zoer-whisperx /opt/zoer-whisperx/venv/bin/python /opt/zoer-whisperx/worker.py --check
sudo install -m 644 processor/societyer-whisperx.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now societyer-whisperx
systemctl status societyer-whisperx
journalctl -u societyer-whisperx -n 30
```

The first job downloads the selected Whisper model and alignment/VAD models from their official sources. `HOME`, `HF_HOME`, `TORCH_HOME`, `XDG_CACHE_HOME` and `NLTK_DATA` must point inside the worker’s writable model directory because the service protects the home filesystem. Run any direct inference checks from the service’s writable working directory too; pyannote probes the current directory for configuration. Model caches persist; recordings, intermediate decoded windows, transcript scratch and successful engine logs are removed after each attempt. A failed child retains at most 32 KB of its most recent log in the private `last-engine-error.log` (0600); inspect it only as an operator, because library diagnostics may contain source text. It is never sent to the UI or journald. The logs sent to journald contain content-free status/error types. The HTTP client uses a named user agent; Cloudflare rejected Python urllib’s default user agent during live setup.

The supervisor verifies each 5 MiB recording chunk against its manifest, starts model inference in a disposable process group, and renews a two-minute Convex lease. Cancellation/revocation kills the child and its ffmpeg processes at the next heartbeat, normally within 20 seconds. Worker restarts recover through a new attempt; pages from an expired attempt cannot be activated. Three interrupted attempts require an explicit retry. Transport retries are bounded; claims run every 15 seconds when idle. One daemon per workspace is sufficient. A second worker cannot claim the same active job.

## Models, language and speakers

Defaults: `small`, automatic language, CPU int8, batch size 4, diarization off. The CPU worker accepts `tiny`, `base`, `small`; larger models require a GPU worker. Recordings are limited to 500 MiB and 24 hours. Ten-minute decode windows with two seconds of context keep waveform memory bounded and preserve global word times. Automatic language is detected on the first window and reused throughout that recording. No speech, unsupported alignment language, model/download failure or unavailable hardware fails visibly; no fabricated transcript is substituted.

For optional speaker identification, the operator must obtain a Hugging Face read token and accept the [WhisperX diarization model terms](https://github.com/m-bain/whisperX/tree/v3.8.6#speaker-diarization). Configure `HF_TOKEN` privately in the service environment, restart and test before enabling it in settings. Do not put it into the public UI or general computer secrets. The CPU worker limits diarization to one hour, runs one global diarization pass and applies those IDs across decode windows. This optional path and GPU operation are not covered by the initial CPU speech test. Manual speaker naming and combining use Societyer’s existing interface.

## Updates, stopping and revocation

- Update the Zoer workspace by installing a newer `meeting-transcription-v<version>` release; Zoer reviews any new permissions before the upgrade applies.
- Upload the reviewed worker to a staging path, install it with `sudo install -m 600 -o zoer-whisperx -g zoer-whisperx STAGED_WORKER /opt/zoer-whisperx/worker.py`, and restart `societyer-whisperx`. A Zoer web deployment does not replace this external process.
- `sudo systemctl stop societyer-whisperx` stops the dedicated worker. Disable the connection in Societyer to revoke access regardless of worker state.
- Rotating the Societyer key requires replacing the Zoer connection’s key and the worker’s private file, then restarting. Disconnecting/turning off the Zoer UI plugin alone does not revoke an external daemon.
- No per-minute OpenAI/Whisper API billing is involved in this local inference path. It consumes server CPU/RAM/disk, Microsoft storage/transfer and Cloudflare/Convex requests under the existing services’ plans.
- Keep adequate node disk headroom before installing models or rolling out Zoer. Do not prune user computer volumes, DDEV sites, project catalogs or protected runtime images to make room.

## Checks

```sh
bun run plugin meeting-transcription test          # worker, bridge, manifest and processor (python3 -m unittest)
bun run plugin meeting-transcription conformance   # package validation and bridge/action conformance
python3 -m unittest discover -s plugins/meeting-transcription/processor -p 'test_*.py'
```

Societyer’s `docs/zoer-whisperx-transcription.md` documents the protocol, permissions, paging, minutes-drafting limits and its Convex/transfer tests. Test a real spoken fixture after dependency changes; normalization tests alone do not establish working WhisperX inference. Use synthetic content for rollout checks and record deployed revisions separately from local builds.
