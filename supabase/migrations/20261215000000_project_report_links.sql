-- Client Report links: a read-only, no-sign-in report page (/report/<token>)
-- that shows a client what they asked for versus what was done.
--
-- Only a SHA-256 hash of the token is stored, so a database read never yields a
-- usable link. The raw token (32 random bytes, base64url) is shown once, at
-- creation. Rows are never hard-deleted; revoking sets revoked_at.
--
-- Security model: RLS is ON and there are deliberately NO policies, and all
-- privileges are revoked from anon and authenticated. The only readers/writers
-- are server routes using the service-role key, which bypasses RLS, after the
-- route has verified the caller (project owner/manager) or the token hash.
-- Additive: new table + index only.

create table if not exists public.project_report_links (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  -- Lowercase hex SHA-256 of the raw token (64 chars).
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_viewed_at timestamptz
);

create index if not exists project_report_links_project_id_idx
  on public.project_report_links (project_id);

alter table public.project_report_links enable row level security;

-- No policies on purpose: with RLS on and no policy, anon/authenticated see
-- nothing even if a grant were added by mistake.
revoke all on public.project_report_links from anon, authenticated, public;

comment on table public.project_report_links is
  'Public read-only client report links. token_hash = sha256(raw token); service-role access only (RLS on, no policies).';
