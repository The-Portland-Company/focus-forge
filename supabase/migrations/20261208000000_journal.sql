-- Journal: a private, per-user log. Each entry belongs to one category
-- (what I enjoy / don't enjoy / don't mind / need more of, or a free-form
-- reflection) and one thread (a theme such as "Family" or "Sales"). Threads
-- are the branches of the Multiverse timeline: they diverge from the main
-- line, and an entry can converge into another entry (converges_to) — a need
-- that feeds something else. An open need (category need_more, resolved_at
-- null) is drawn as a possible future; resolving it folds it into the past.
--
-- Strictly owner-only: one policy, user_id = auth.uid(). Additive.
create table if not exists public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  category text not null default 'reflection'
    check (category in ('enjoy', 'dont_enjoy', 'dont_mind', 'need_more', 'reflection')),
  thread text not null default '',
  title text not null,
  body text not null default '',
  entry_date date not null default current_date,
  target_date date,
  resolved_at timestamptz,
  converges_to uuid references public.journal_entries(id) on delete set null,
  order_index integer not null default 0,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists journal_entries_user_idx
  on public.journal_entries (user_id, entry_date, order_index)
  where deleted_at is null;

create index if not exists journal_entries_converges_to_idx
  on public.journal_entries (converges_to)
  where converges_to is not null;

alter table public.journal_entries enable row level security;

drop policy if exists journal_entries_own on public.journal_entries;
create policy journal_entries_own on public.journal_entries
  for all
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.journal_entries from anon, authenticated;
grant select, insert, update, delete on public.journal_entries to authenticated;

drop trigger if exists set_journal_entries_updated_at on public.journal_entries;
do $$
begin
  if exists (select 1 from pg_proc where proname = 'update_updated_at_column') then
    create trigger set_journal_entries_updated_at
      before update on public.journal_entries
      for each row execute function public.update_updated_at_column();
  end if;
end $$;
