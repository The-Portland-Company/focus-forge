# DevNotes: "User Reported — Unauthenticated"

Source of truth in code: `lib/devnotes-unauth.ts` (server) and
`lib/devnotes-unauth-shared.ts` (client-safe).

## Representation

`tasks.devnotes_meta` holds `[DEVNOTES_META:<base64 JSON>]`. Fields written by Forge:

| field | meaning |
| --- | --- |
| `unauthenticated: true` | flagged; badge shown, completion blocked, email says "User Reported — Unauthenticated" (Workstream G reads exactly this field) |
| `unauthenticated_cleared_at`, `unauthenticated_cleared_by` | audit trail after a human clears the flag (`unauthenticated` is then removed) |

Display label (single constant): `User Reported — Unauthenticated`.
`creator_email`, `creator_name` (already stamped by the DevNotes package) and optional `report_url` are unchanged.

## Contract for Workstream E / VarCentral (how Forge decides "unauthenticated")

DevNotes are created with `POST /api/mobile/tasks` by a SERVER holding a Forge credential (PAT / TPC client token), never by the visitor's browser. Forge sets `unauthenticated: true` when EITHER:

1. the request has the header `X-DevNotes-Reporter-Auth: anonymous`, OR
2. the meta token has no non-empty `creator_email` (fail closed).

It is `false` only when there is no such header AND `creator_email` is stamped from a verified user session.

E must therefore: send `X-DevNotes-Reporter-Auth: anonymous` on every submission from the public/anonymous endpoint (no end-user token), and never put an unverified email into `creator_email`. Authenticated in-app submissions send no header and stamp `creator_email` from the verified session.

Forge ignores any `unauthenticated*` field the client puts inside the meta or the body; the flag is rewritten server-side on create and cannot be set or cleared by an update that edits `devnotes_meta` or `description`. For flagged reports Forge does not look up a Forge profile from `creator_email` to credit `created_by` (the email is unverified).

## Completion block

A flagged task cannot be marked completed by anyone until a human clears the flag. Enforced centrally in `SupabaseAdapter.updateTask` (throws `UnauthenticatedCompletionBlockedError`, code `unauthenticated_report_requires_review`), which every API/MCP/web write uses:

- `PATCH /api/mobile/tasks/:id` -> HTTP 409 `{error:{code:"unauthenticated_report_requires_review"}}`
- `PUT /api/tasks/:id` -> HTTP 409 `{code: ...}`
- MCP `update_task` / `set_status` -> `isError` result `unauthenticated_report_requires_review: ...`
- in-app AI agent `completeTask` -> refused
- public share link `PATCH /api/share/:token/tasks/:taskId` -> HTTP 409 (`code`); a share-link holder is never a human reviewer, and it bypasses the adapter, so it has its own guard
- legacy `PUT /api/sync/tasks/:id`, `POST /api/sync/tasks/:id/complete`, `POST /api/sync/bulk` (update) -> 409 / per-op error; also refuse any body that touches `devnotes_meta` on a flagged task

All guards fail closed: if the stored meta cannot be read (error or missing row) while a guarded change is requested, the write is refused.

## Clearing the flag (human only)

- Web: task modal shows a "Clear flag" button -> `PUT /api/tasks/:id {"clearUnauthenticatedFlag": true}` (signed-in web session).
- Mobile API: `PATCH /api/mobile/tasks/:id {"clear_unauthenticated_flag": true}` with a Supabase user-session JWT. PATs and TPC tokens get 403 unless the TPC client id is listed in `FORGE_HUMAN_TPC_CLIENT_IDS` (comma separated; default none).
- MCP cannot clear it.
- Clearing and completing are separate requests.

## Hand-offs

- VarCentral (`app/devnotes.js` vendored widget): show reports from unauthenticated submitters in a distinct color (suggest the badge palette: orange `#fdba74` on `rgba(249,115,22,.15)`, border `rgba(249,115,22,.5)`); send the header above.
- Workstream E: Turnstile / rate limit / sanitize, and sending the header.
- Client-report page badge (`lib/client-report/render.ts`): deferred, owned by another session.
- No DB-level trigger (a migration was out of scope); any new write path that bypasses `SupabaseAdapter.updateTask` must call `isTaskWriteBlocked`.
