# Hugging Face Hub CLI plugin

This Zoer plugin adds the official `hf` command as an optional, terminal-only
CLI for Docker- and Kubernetes-managed computers. It is released from this
repository as `hugging-face-v<version>`.

## What is installed

When a user selects **Hugging Face Hub CLI** while creating a computer and
keeps **Auto-install on start** enabled, Zoer installs the official
`huggingface_hub` package into an isolated Python 3.12 environment managed by
`uv`. The environment is stored under `/opt/huggingface-cli`, and `hf` is
exposed at `/usr/local/bin/hf`. Bootstrapping Python is necessary because the
current desktop image's system Python is older than the CLI supports.

The install also generates the version-matched `hf-cli` Agent Skill under the
`kasm-user` account. It is available to Codex, Claude Code, OpenCode, and other
agents that read the Agent Skills locations. It should also appear in Zoer's
installed Skills view once that view refreshes.

Additional Hugging Face workflow skills are deliberately opt-in. From the
computer terminal:

```bash
hf skills list
hf skills add huggingface-datasets --global --claude
```

This keeps each computer's agent context focused and lets the installed CLI
resolve the current official marketplace rather than baking a stale list into
Zoer.

## Authentication

Open the computer terminal and run:

```bash
hf auth login
```

Authentication is stored inside that computer's Hugging Face configuration.
The plugin does not route Zoer chat through `hf`, inject a token from backend
environment variables, or expose a Hugging Face token through plugin config.

## Current boundary

This is a declarative `ai-provider` package: the manifest is the whole plugin.
It has no `entrypoint` and no code; Zoer reads `aiProvider` (install, version,
auth and setup commands) and runs them on a computer only after a user selects
the CLI for it. `ai-provider` is Zoer's install/probe contract for per-computer
CLIs. `chatRuntime` is false: `hf` is a
Hub operations client, not an AI coding/chat agent. The plugin does not add
host-rendered Hub actions, background sync, or a Hugging Face-specific token
binding UI.
