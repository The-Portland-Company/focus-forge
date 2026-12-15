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
-- invalidates every unlock cookie issued earlier.
--
-- Attempt limiting is per link and atomic in the database (row lock), so it
-- holds under parallel guesses and does not depend on any client IP:
--   * report_link_begin_attempt: reserves one attempt. At most 10 attempts per
--     15-minute window per link; the 11th locks the link until the window ends.
--   * report_link_register_failure: counts a wrong passcode. From the 5th
--     consecutive failure the link locks for 1,2,4,8 minutes, capped at 15.
--   * A lock is never extended by further attempts, so a link holder cannot
--     keep the real client out beyond 15 minutes at a time. The owner can clear
--     it at once by setting a new passcode.

alter table public.project_report_links
  add column if not exists access_mode text not null default 'members',
  add column if not exists allowed_emails text[] not null default '{}',
  add column if not exists passcode_hash text,
  add column if not exists passcode_version integer not null default 0,
  add column if not exists passcode_failures integer not null default 0,
  add column if not exists passcode_locked_until timestamptz,
  add column if not exists passcode_window_started timestamptz,
  add column if not exists passcode_window_attempts integer not null default 0;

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

create or replace function public.report_link_begin_attempt(p_link_id uuid)
returns table(allowed boolean)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  r public.project_report_links%rowtype;
begin
  select * into r from public.project_report_links where id = p_link_id for update;
  if not found then
    return query select false;
    return;
  end if;
  if r.passcode_locked_until is not null and r.passcode_locked_until > now() then
    return query select false;
    return;
  end if;
  if r.passcode_window_started is null or r.passcode_window_started <= now() - interval '15 minutes' then
    update public.project_report_links
      set passcode_window_started = now(), passcode_window_attempts = 1
      where id = p_link_id;
    return query select true;
    return;
  end if;
  if r.passcode_window_attempts >= 10 then
    update public.project_report_links
      set passcode_locked_until = r.passcode_window_started + interval '15 minutes'
      where id = p_link_id;
    return query select false;
    return;
  end if;
  update public.project_report_links
    set passcode_window_attempts = passcode_window_attempts + 1
    where id = p_link_id;
  return query select true;
end;
$$;

create or replace function public.report_link_register_failure(p_link_id uuid)
returns void
language sql
security definer
set search_path = pg_catalog, public
as $$
  update public.project_report_links
  set passcode_failures = passcode_failures + 1,
      passcode_locked_until = case
        when (passcode_locked_until is null or passcode_locked_until <= now())
         and passcode_failures + 1 >= 5
        then now() + least(interval '15 minutes', interval '1 minute' * power(2, least(passcode_failures + 1 - 5, 10)))
        else passcode_locked_until
      end
  where id = p_link_id;
$$;

create or replace function public.report_link_clear_attempts(p_link_id uuid)
returns void
language sql
security definer
set search_path = pg_catalog, public
as $$
  update public.project_report_links
  set passcode_failures = 0, passcode_locked_until = null,
      passcode_window_started = null, passcode_window_attempts = 0
  where id = p_link_id;
$$;

revoke all on function public.report_link_begin_attempt(uuid) from public, anon, authenticated;
revoke all on function public.report_link_register_failure(uuid) from public, anon, authenticated;
revoke all on function public.report_link_clear_attempts(uuid) from public, anon, authenticated;
grant execute on function public.report_link_begin_attempt(uuid) to service_role;
grant execute on function public.report_link_register_failure(uuid) to service_role;
grant execute on function public.report_link_clear_attempts(uuid) to service_role;
