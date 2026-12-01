-- Schedule daily retention jobs for email_action_log (7 days) and make sure
-- the existing ai_decision_traces (30 days) cron is present.
--
-- INFRA: pg_cron must be available (it is in Supabase). On a plain throwaway
-- Postgres (the CI migration-replay gate) the extension is absent, so this
-- file is a warning there — same pattern as 20261026000000_ai_decision_traces
-- _retention.sql and 20260918000000_jev_triage_cron.sql. Everything here is
-- idempotent and does not delete data at apply time.

create extension if not exists pg_cron with schema pg_cron;

-- -------------------------------------------------------------------------
-- email_action_log: 7-day purge (function already exists; this only schedules)
-- Daily at 09:15 UTC (~1:15am US Pacific), just after traces retention.
-- -------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.purge_email_action_log()') is not null
     and exists (select 1 from pg_namespace where nspname = 'cron') then
    -- Unschedule a prior copy of this job so re-applying is idempotent.
    if exists (select 1 from cron.job where jobname = 'purge_email_action_log') then
      perform cron.unschedule('purge_email_action_log');
    end if;
    perform cron.schedule(
      'purge_email_action_log',
      '15 9 * * *',
      $cron$select public.purge_email_action_log();$cron$
    );
  end if;
end
$$;

-- -------------------------------------------------------------------------
-- ai_decision_traces: ensure the 30-day job exists (do not reset a live job).
-- -------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.ai_decision_traces') is not null then
    create index if not exists ai_decision_traces_created_at_idx
      on public.ai_decision_traces (created_at);
  end if;

  if to_regclass('public.ai_decision_traces') is not null
     and exists (select 1 from pg_namespace where nspname = 'cron')
     and not exists (
       select 1 from cron.job where jobname = 'ai_decision_traces_retention'
     ) then
    perform cron.schedule(
      'ai_decision_traces_retention',
      '0 9 * * *',
      $cron$
      do $job$
      begin
        if to_regclass('public.ai_decision_traces') is not null then
          delete from public.ai_decision_traces
           where created_at < now() - interval '30 days';
        end if;
      end
      $job$;
      $cron$
    );
  end if;
end
$$;
