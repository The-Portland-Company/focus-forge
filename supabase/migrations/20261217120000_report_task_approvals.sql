-- Client Report: per-task approvals ("Approved by TPC" / "Approved by <client>").
--
-- One row per (project, task, side). Written only by the report POST handler
-- (/report/<token>), which has already checked report access, a signed-in
-- identity, a CSRF token and that the task belongs to the project. The row
-- records who approved and when, which is the accountability for the toggle.
--
-- Security model: same as project_report_links. RLS is ON with NO policies and
-- every privilege is revoked from anon/authenticated/public; only the
-- service-role key (which bypasses RLS) reads or writes. Additive: new table.

create table if not exists public.report_task_approvals (
  project_id uuid not null references public.projects(id) on delete cascade,
  task_id uuid not null references public.tasks(id) on delete cascade,
  side text not null check (side in ('tpc', 'client')),
  approved boolean not null default true,
  approved_by_user uuid,
  approved_by_email text,
  approved_by_name text,
  approved_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, task_id, side)
);

alter table public.report_task_approvals enable row level security;

-- No policies on purpose: with RLS on and no policy, anon/authenticated see
-- nothing even if a grant were added by mistake.
revoke all on public.report_task_approvals from anon, authenticated, public;

comment on table public.report_task_approvals is
  'Per-task approvals shown on the client report. Service-role access only (RLS on, no policies).';
