-- Two-step task completion environment: tasks can be "completed on Staging"
-- (orange) vs "completed on Production" (green). First completion marks a task
-- 'staging'; a separate promote action marks it 'production'. A colored dot
-- appears on completed tasks on hover; a global toggle (profiles.show_env_indicator)
-- and a per-project override (projects.show_env_indicator) control visibility.
--
-- Storage decision: the GLOBAL flag lives on `profiles.show_env_indicator`
-- (NOT user_preferences), to match the other UI toggles the settings page
-- already reads/writes there (animations_enabled, dock_badge_enabled) and keep
-- plumbing minimal. The per-project override lives on `projects.show_env_indicator`
-- (NULL = inherit the user global).

-- tasks.completed_env: null when not completed; 'staging' on first completion;
-- 'production' once promoted.
ALTER TABLE public.tasks
  ADD COLUMN IF NOT EXISTS completed_env TEXT
    CHECK (completed_env IN ('staging', 'production'));

-- Backfill: historical completed tasks stay green (treated as Production).
UPDATE public.tasks
  SET completed_env = 'production'
  WHERE completed = true AND completed_env IS NULL;

-- Global toggle (default ON / shown), mirrors dock_badge_enabled.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS show_env_indicator BOOLEAN NOT NULL DEFAULT true;

-- Per-project override: NULL = inherit the user's global flag.
ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS show_env_indicator BOOLEAN;
