-- Speeds the per-project task read (api/projects/[id]/view) and the monolithic
-- .in("project_id", …) scan in load-database. Plain (non-CONCURRENT) so it runs
-- inside the migration runner's transaction; cheap on this workspace's scale.
create index if not exists idx_tasks_project_active_created
  on public.tasks (project_id, created_at desc)
  where deleted_at is null;
