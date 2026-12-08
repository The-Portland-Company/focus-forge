---
name: "focus-forge"
description: "Use when the user wants to search or create Focus Forge organizations, projects, task lists, or tasks from any workspace. Trigger on requests to create in Forge, search Forge, connect Forge's MCP, or resolve Forge organizations, projects, sections/task lists, or tasks before creating work."
requires:
  binaries:
  - "node"
metadata:
  version: "0.1.0"
  openclaw:
    emoji: "🧱"
    requires:
      anyBins:
      - "node"
---

# Forge CRUD

Resolve the right Forge parent entities, show existing matches, and create the requested work item through a user-scoped Forge API token.

## Purpose

Search and create Focus Forge organizations, projects, task lists, and tasks from any workspace using Forge's existing PAT-backed API and a deterministic helper script.

## When to Use

- User asks to create a task in Forge.
- User asks to create a task list, project, or organization in Forge.
- User asks to search Forge for organizations, projects, task lists, or tasks.
- User asks to complete, reopen, or update an existing Forge task.
- User wants Codex to resolve the correct Forge parent before creating work.

## Product Overview

Focus Forge is The Portland Company's project management app, which is also an email inbox.

- App: https://app.focusforge.dev. The old address, focusforge.theportlandcompany.com, still works. focusforge.dev is the marketing site but forwards API calls to the app.
- API docs: https://app.focusforge.dev/developer/api. This page is generated from the code's route list. There is no OpenAPI file for projects or tasks.
- Hierarchy: organization > project > task list (called sections in the API) > task. Goals and plans also exist, and so do email routes.

## Connecting (pick one)

### Option A: MCP server (preferred)

Forge has its own MCP server with about 34 tools covering projects, task lists, tasks, goals, email and billing.

- URL: https://app.focusforge.dev/api/mcp
- Auth: OAuth through The Portland Company login site (auth.theportlandcompany.com), with scopes forge:read and forge:write. It also accepts tokens starting `tpc_pat_`, which are issued by the TPC login site.
- It does NOT accept the personal access tokens made in Forge's Settings.

To add it:

- claude.ai / Claude app: go to Settings > Connectors (or Connections) > Add custom connector, paste the URL above, then sign in with your TPC account when prompted.
- Claude Code CLI: run `claude mcp add --transport http focus-forge https://app.focusforge.dev/api/mcp`, then run `/mcp` to authenticate.

Once Forge MCP tools are in the tool list, use them instead of the helper script.

### Option B: Mobile API with the helper script

Use this when the MCP server isn't connected.

1. In Forge, open Settings > Personal Access Tokens (https://app.focusforge.dev/settings?section=api-keys).
2. Create a token with a name, an expiry date, and the scopes you need: read for search, write for create and update. Admin also exists. Each account can have up to 20 active tokens. Organization API keys are made separately, in each organization's settings.
3. Set `FORGE_BASE_URL=https://app.focusforge.dev` and `FORGE_PAT=<token>` as environment variables, or put them in ~/.codex/.env. Never paste the token into chat.

## Core Workflow

1. Use the helper script under scripts/forge-mobile-api.mjs rather than ad hoc HTTP calls.
2. Read FORGE_BASE_URL and FORGE_PAT from the process environment first, then fall back to ~/.codex/.env if they are not already set.
3. Search before creating anything and resolve parent entities before child entities.
4. When multiple matches exist, present a short list of candidates and include a Create new option rather than silently inventing a parent.
5. Use the user-facing term task list in replies, while mapping it to Forge sections internally.
6. Use user-scoped auth only. Do not use direct service-role database writes from this skill.
7. To mark a task done, resolve its id (search tasks), then run `complete task --id <id>` (PATCHes completed + completed_at). Use `reopen task --id <id>` to undo, or `update task --id <id>` to edit fields.

## Entity Mapping

- organization = organizations
- project = projects
- task list = sections
- task = tasks

## Resolution Order

1. For an organization, search organizations by name and offer Create new organization only when needed.
2. For a project, resolve the organization first, then search projects inside that organization before creating one.
3. For a task list, resolve the organization and project first, then search task lists within the project before creating one.
4. For a task, resolve the organization and project first, optionally resolve the task list, then search similar tasks within that project before creating one.

## Output Rules

- Keep candidate lists short and readable.
- Prefer exact or obvious name matches first, then broader substring matches.
- If a prompt uniquely identifies an existing parent entity, you may create immediately after resolving it internally.
- If auth is missing or invalid, report the exact missing variable or API error.

## References

- Read references/api-contract.md for the exact Forge endpoint contract and PAT scope requirements.

## Example Prompts

- Create a task in Forge for fixing the onboarding modal.
- Find the right Forge project for Client X and add a task list called Backlog.
- Search Forge for Politogy and create a project if it does not already exist.

## Non-Native Targets

- Claude Code: documented in the repo only; do not emit fake skill bundles for this target.
- Grok: documented in the repo only; do not emit fake skill bundles for this target.