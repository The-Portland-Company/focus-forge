-- Partial index backing getUnreadBadgeCountForUser (mailbox + inbox-visible
-- statuses, unread, not spam). Classification is nullable, so the predicate
-- must include IS NULL the same way the query does.
--
-- CREATE INDEX CONCURRENTLY cannot run inside a transaction, and both
-- `supabase db push` and this repo's migration-replay paths apply each file
-- transactionally (or as a single script that may be wrapped). Use a regular
-- CREATE INDEX IF NOT EXISTS so the migration applies cleanly. On a large
-- live table, build the same index online from the SQL editor instead:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_email_threads_mailbox_unread_inbox
--     ON public.email_threads (mailbox_id, status)
--     WHERE is_unread = true
--       AND (classification IS NULL OR classification <> 'spam');

CREATE INDEX IF NOT EXISTS idx_email_threads_mailbox_unread_inbox
  ON public.email_threads (mailbox_id, status)
  WHERE is_unread = true
    AND (classification IS NULL OR classification <> 'spam');
