-- One TPC identity maps to at most one Forge profile. resolveForgeProfile
-- relinks tpc_sub on a verified-email match; this index makes a double-link
-- impossible and lets the loser of a race fall back to the fast path.
-- Idempotent: same index as 20260925090000_task_source_tpc_identity.sql, so
-- this is a no-op where that migration already ran.
create unique index if not exists profiles_tpc_sub_key
  on public.profiles (tpc_sub)
  where tpc_sub is not null;
