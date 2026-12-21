"use client";

import { useState } from "react";
import {
  isUnauthenticatedTask,
  UNAUTHENTICATED_LABEL,
} from "@/lib/devnotes-unauth-shared";

/**
 * Lets a signed-in human clear the "User Reported — Unauthenticated" flag
 * (PUT /api/tasks/:id {clearUnauthenticatedFlag: true}). Until it is cleared,
 * the task cannot be completed by anyone or anything.
 */
export function ClearUnauthenticatedFlagButton({
  task,
}: {
  task?: { id?: string } | null;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!task?.id || !isUnauthenticatedTask(task)) return null;

  const clear = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clearUnauthenticatedFlag: true }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      window.location.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
      setBusy(false);
    }
  };

  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={clear}
        disabled={busy}
        title={`Confirm you reviewed this report and remove "${UNAUTHENTICATED_LABEL}". Required before the task can be completed.`}
        className="shrink-0 rounded border border-orange-500/50 px-1.5 py-px text-[10px] font-semibold text-orange-300 hover:bg-orange-500/20 disabled:opacity-50"
      >
        {busy ? "Clearing…" : "Clear flag"}
      </button>
      {error ? <span className="text-[10px] text-red-400">{error}</span> : null}
    </span>
  );
}
