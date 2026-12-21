import { ShieldAlert } from "lucide-react";
import {
  isUnauthenticatedTask,
  UNAUTHENTICATED_LABEL,
} from "@/lib/devnotes-unauth-shared";

interface UnauthenticatedBadgeProps {
  /** Any task-shaped object (camelCase `devnotesMeta` or snake_case `devnotes_meta`). */
  task?: unknown;
  className?: string;
}

/**
 * "User Reported — Unauthenticated" badge. Renders next to a task title (after
 * <TaskSourceIcon>) when the task's DevNotes meta carries `unauthenticated:
 * true`. Orange so it stands out from the amber DevNotes sticky-note icon.
 * Server component compatible (no hooks).
 */
export function UnauthenticatedBadge({
  task,
  className = "",
}: UnauthenticatedBadgeProps) {
  if (!isUnauthenticatedTask(task)) return null;

  return (
    <span
      data-testid="unauthenticated-badge"
      title={UNAUTHENTICATED_LABEL}
      className={`mr-1.5 inline-flex shrink-0 items-center gap-1 rounded border border-orange-500/50 bg-orange-500/15 px-1.5 py-px align-middle text-[10px] font-semibold leading-4 text-orange-300 ${className}`.trim()}
    >
      <ShieldAlert className="h-3 w-3" aria-hidden="true" />
      {UNAUTHENTICATED_LABEL}
    </span>
  );
}
