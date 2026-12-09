# Focus: Forge — Claude/Codex Skill

Search, create, and update Focus Forge organizations, projects, task lists, and
tasks from any workspace using Forge's PAT-backed mobile API and a deterministic
helper script.

## Layout

- `SKILL.md` — skill definition and workflow (the entry point an agent reads).
- `references/api-contract.md` — the Forge mobile API contract + helper-script command map.
- `scripts/forge-mobile-api.mjs` — Node helper that wraps the API (search/create/update/complete/reopen/delete).
- `agents/openai.yaml` — agent manifest.

## Auth

The helper reads `FORGE_BASE_URL` and `FORGE_PAT` from the environment, falling
back to `~/.codex/.env`. **No credentials are stored in this repo.**

## Usage

```bash
node scripts/forge-mobile-api.mjs search organizations --query "Portland"
node scripts/forge-mobile-api.mjs create task --project-id <id> --name "Do thing"
node scripts/forge-mobile-api.mjs complete task --id <task-id>
```

See `references/api-contract.md` for the full command list.

## Install

Clone into your skills directory (e.g. `~/.claude/skills/focus-forge` or
`~/.codex/skills/focus-forge`).
