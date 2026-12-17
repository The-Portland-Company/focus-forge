-- Client Report links: retire the passcode mode.
--
-- /report/<token> is now gated by TPC Auth sign-in only:
--   members (default)  signed-in member of the project or its organization
--   emails             signed-in viewer whose verified email is in allowed_emails (members also pass)
--   public             anyone with the link
--
-- Existing passcode links are converted so none becomes more open than before:
-- a passcode link that listed emails becomes 'emails'; any other becomes
-- 'members'. The passcode itself is discarded with the columns below.
-- The project_shares passcode (/share) is a separate system and is untouched.
-- RLS stance is unchanged: RLS on, no policies, service-role access only.

update public.project_report_links
  set access_mode = 'emails'
  where access_mode = 'passcode' and coalesce(array_length(allowed_emails, 1), 0) > 0;

update public.project_report_links
  set access_mode = 'members'
  where access_mode = 'passcode';

drop function if exists public.report_link_begin_attempt(uuid);
drop function if exists public.report_link_register_failure(uuid);
drop function if exists public.report_link_clear_attempts(uuid);

alter table public.project_report_links
  drop column if exists passcode_hash,
  drop column if exists passcode_version,
  drop column if exists passcode_failures,
  drop column if exists passcode_locked_until,
  drop column if exists passcode_window_started,
  drop column if exists passcode_window_attempts;

alter table public.project_report_links
  drop constraint if exists project_report_links_access_mode_check;
alter table public.project_report_links
  add constraint project_report_links_access_mode_check
  check (access_mode in ('members', 'emails', 'public'));

-- Grants unchanged: nothing for anon/authenticated (see 20261215000000).
revoke all on public.project_report_links from anon, authenticated, public;
