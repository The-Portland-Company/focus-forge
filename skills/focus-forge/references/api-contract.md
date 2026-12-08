# Forge Mobile API Contract

This skill uses Forge's existing mobile-friendly API routes with a bearer token.

## Auth

- Header: `Authorization: Bearer <FORGE_PAT>`
- Token type: Forge personal access token
- Required scopes:
  - `read` for search (`GET`)
  - `write` for create / update / delete (`POST`, `PATCH`, `DELETE`)

## Endpoints

### Organizations

- `GET /api/mobile/organizations`
- `POST /api/mobile/organizations`

Create payload:

```json
{
  "name": "Organization Name",
  "color": "#6B7280"
}
```

### Projects

- `GET /api/mobile/projects?organizationId=<org-id>`
- `POST /api/mobile/projects`

Create payload:

```json
{
  "name": "Project Name",
  "organization_id": "<org-id>",
  "color": "#6B7280"
}
```

### Task Lists

Task lists are backed by Forge `sections`.

- `GET /api/mobile/projects/<project-id>/task-lists`
- `POST /api/mobile/projects/<project-id>/task-lists`

Create payload:

```json
{
  "name": "Backlog"
}
```

### Tasks

- `GET /api/mobile/tasks?projectId=<project-id>`
- `POST /api/mobile/tasks`
- `PATCH /api/mobile/tasks/<task-id>` — update an existing task
- `DELETE /api/mobile/tasks/<task-id>` — delete a task

Create payload accepts Forge task fields such as:

```json
{
  "name": "Fix homepage bug",
  "project_id": "<project-id>",
  "section_id": "<task-list-id>",
  "description": "Optional details",
  "priority": 4,
  "due_date": "2026-04-13",
  "due_time": "15:30:00",
  "parent_id": "<parent-task-id>"
}
```

#### Completing / updating a task

`PATCH /api/mobile/tasks/<task-id>` accepts the same task fields as create.
Completion is stored on the `tasks.completed` (boolean) and `tasks.completed_at`
(timestamp) columns, so to mark a task done:

```json
{ "completed": true, "completed_at": "2026-06-15T20:00:00.000Z" }
```

To reopen: `{ "completed": false, "completed_at": null }`.

## Helper Script Commands

`scripts/forge-mobile-api.mjs` wraps the endpoints above. Each command prints
`{ "ok": true, "data": ... }` on success or `{ "ok": false, "error": ... }` on
failure.

| Command | Method + endpoint |
| --- | --- |
| `search organizations [--query <text>]` | `GET /api/mobile/organizations` |
| `create organization --name <name> [--color <hex>]` | `POST /api/mobile/organizations` |
| `search projects --organization-id <id> [--query <text>]` | `GET /api/mobile/projects` |
| `create project --organization-id <id> --name <name> [--color <hex>]` | `POST /api/mobile/projects` |
| `search task-lists --project-id <id> [--query <text>]` | `GET /api/mobile/projects/<id>/task-lists` |
| `create task-list --project-id <id> --name <name>` | `POST /api/mobile/projects/<id>/task-lists` |
| `search tasks --project-id <id> [--query <text>]` | `GET /api/mobile/tasks` |
| `create task --project-id <id> --name <name> [--section-id] [--description] [--priority] [--due-date] [--due-time] [--parent-id]` | `POST /api/mobile/tasks` |
| `update task --id <id> [--name] [--description] [--priority] [--due-date] [--due-time] [--section-id] [--completed <true\|false>]` | `PATCH /api/mobile/tasks/<id>` |
| `complete task --id <id>` | `PATCH /api/mobile/tasks/<id>` (`completed: true`, `completed_at: now`) |
| `reopen task --id <id>` | `PATCH /api/mobile/tasks/<id>` (`completed: false`, `completed_at: null`) |

`complete`/`reopen`/`update` need the task id — resolve it first with
`search tasks --project-id <id> --query <text>`.

## Search Strategy

The mobile endpoints do not expose a dedicated free-text search API for these entities. The helper script fetches the relevant collection and filters client-side:

- organizations: filter by `name`
- projects: filter by `name` within one organization
- task lists: filter by `name` within one project
- tasks: filter by `name` and `description` within one project

Prefer exact case-insensitive matches first, then substring matches.
