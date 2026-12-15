-- Client Report links: access control.
--
-- access_mode decides who may open /report/<token>:
--   members  (default) signed-in member of the project or its organization
--   emails             signed-in viewer whose verified email is in allowed_emails (members also pass)
--   passcode           viewer who knows the passcode (members / allow-listed emails also pass)
--   public             anyone with the link
--
-- Existing links become 'members' (the column default fills them), so no link
-- is public unless an owner/manager explicitly chooses it. Additive only.
-- RLS stance is unchanged: RLS on, no policies, service-role access only.
--
-- passcode_hash is a salted scrypt hash (salt:hash), never retrievable.
-- passcode_version is bumped whenever the passcode or the mode changes, which
-- invalidates every unlock cookie issued earlier. passcode_failures and
-- passcode_locked_until implement the per-link attempt lockout.

alter table public.project_report_links
  add column if not exists access_mode text not null default 'members',
  add column if not exists allowed_emails text[] not null default '{}',
  add column if not exists passcode_hash text,
  add column if not exists passcode_version integer not null default 0,
  add column if not exists passcode_failures integer not null default 0,
  add column if not exists passcode_locked_until timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'project_report_links_access_mode_check'
  ) then
    alter table public.project_report_links
      add constraint project_report_links_access_mode_check
      check (access_mode in ('members', 'emails', 'passcode', 'public'));
  end if;
end $$;

-- Explicit for clarity on any pre-existing rows.
update public.project_report_links set access_mode = 'members' where access_mode is null;

-- Grants unchanged: nothing for anon/authenticated (see 20261215000000).
revoke all on public.project_report_links from anon, authenticated, public;
