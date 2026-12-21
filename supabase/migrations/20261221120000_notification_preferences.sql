-- Notification suppression ("unsubscribe") records for DevNote notify-all emails.
--
-- One row = "do not email <email> for <scope_type>:<scope_id>". Five independent
-- scopes: the notification TYPE, the task PARENT, the SECTION, the PROJECT, the
-- ORG. The send path skips a recipient when ANY of the five scopes of the
-- notification is suppressed for that email.
--
-- Keyed by lower-cased email (always present; also covers people with no profile)
-- with an optional profile_id for traceability. Unsubscribe links carry a sealed,
-- stateless token (AES-256-GCM, see lib/notifications/unsubscribe-token.ts), so
-- there is NO token table and nothing guessable in a URL.
--
-- Security model: same as report_task_approvals. RLS ON with NO policies and all
-- privileges revoked from anon/authenticated/public; only the service-role key
-- reads or writes. Additive: new table. NOT applied by this change.

create table if not exists public.notification_preferences (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email = lower(email)),
  profile_id uuid references public.profiles(id) on delete set null,
  scope_type text not null
    check (scope_type in ('type', 'task_parent', 'section', 'project', 'org')),
  -- For 'type' this is the notification type key (e.g. devnote_task_created);
  -- for the others it is the uuid of the parent task / section / project / org.
  scope_id text not null check (length(scope_id) between 1 and 128),
  created_at timestamptz not null default now(),
  source text not null default 'email_link',
  unique (email, scope_type, scope_id)
);

create index if not exists notification_preferences_email_idx
  on public.notification_preferences (email);

alter table public.notification_preferences enable row level security;

revoke all on public.notification_preferences from anon, authenticated, public;

comment on table public.notification_preferences is
  'Email suppression records per (email, scope_type, scope_id). Service-role access only (RLS on, no policies).';
