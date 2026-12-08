"use client";

// Journal page body: the Multiverse timeline on top, the entries grouped by
// category underneath, and one editor for creating and changing an entry.
// Talks to /api/mobile/journal (cookie session on the web, bearer on iOS).
import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { useToast } from "@/contexts/ToastContext";
import {
  JOURNAL_CATEGORIES,
  JOURNAL_CATEGORY_META,
  type JournalCategory,
  type JournalEntry,
} from "@/lib/journal/types";
import type { MultiverseLayout } from "@/lib/journal/multiverse";
import { MultiverseChart } from "./multiverse-chart";

type Draft = {
  id: string | null;
  category: JournalCategory;
  thread: string;
  title: string;
  body: string;
  entryDate: string;
  targetDate: string;
  resolved: boolean;
  convergesTo: string;
};

const today = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const newDraft = (category: JournalCategory): Draft => ({
  id: null,
  category,
  thread: "",
  title: "",
  body: "",
  entryDate: today(),
  targetDate: "",
  resolved: false,
  convergesTo: "",
});

const draftFrom = (e: JournalEntry): Draft => ({
  id: e.id,
  category: e.category,
  thread: e.thread,
  title: e.title,
  body: e.body,
  entryDate: e.entryDate,
  targetDate: e.targetDate ?? "",
  resolved: Boolean(e.resolvedAt),
  convergesTo: e.convergesTo ?? "",
});

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || json.error) {
    throw new Error(json?.error?.message || "Something went wrong");
  }
  return json.data as T;
}

const fieldClass =
  "w-full rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-400 focus:outline-none";
const labelClass = "mb-1 block text-xs font-medium text-zinc-400";

export function JournalView() {
  const { showToast } = useToast();
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [layout, setLayout] = useState<MultiverseLayout | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api<{ entries: JournalEntry[]; multiverse: MultiverseLayout }>(
        "/api/mobile/journal",
      );
      setEntries(data.entries);
      setLayout(data.multiverse);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const threads = useMemo(
    () => [...new Set(entries.map((e) => e.thread).filter(Boolean))].sort(),
    [entries],
  );

  const save = async () => {
    if (!draft || saving) return;
    if (!draft.title.trim()) {
      showToast("error", "Give the entry a title");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        category: draft.category,
        thread: draft.thread,
        title: draft.title,
        body: draft.body,
        entryDate: draft.entryDate,
        targetDate: draft.targetDate || null,
        convergesTo: draft.convergesTo || null,
        // Only touch resolved when it actually changes, so the original
        // "met on" time is not overwritten by an unrelated edit.
        ...(draft.id
          ? Boolean(entries.find((e) => e.id === draft.id)?.resolvedAt) !== draft.resolved
            ? { resolved: draft.resolved }
            : {}
          : draft.resolved
            ? { resolved: true }
            : {}),
      };
      if (draft.id) {
        await api(`/api/mobile/journal/${draft.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      } else {
        await api("/api/mobile/journal", { method: "POST", body: JSON.stringify(payload) });
      }
      setDraft(null);
      await load();
    } catch (error) {
      showToast("error", error instanceof Error ? error.message : "Could not save the entry");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!draft?.id || saving) return;
    if (!window.confirm("Delete this entry?")) return;
    setSaving(true);
    try {
      await api(`/api/mobile/journal/${draft.id}`, { method: "DELETE" });
      setDraft(null);
      await load();
    } catch (error) {
      showToast("error", error instanceof Error ? error.message : "Could not delete the entry");
    } finally {
      setSaving(false);
    }
  };

  const open = (id: string) => {
    const entry = entries.find((e) => e.id === id);
    if (entry) setDraft(draftFrom(entry));
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-16 text-sm text-zinc-400">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading your journal…
      </div>
    );
  }

  if (failed) {
    return (
      <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-6 text-sm text-zinc-300">
        <p>Your journal could not be loaded.</p>
        <button
          onClick={() => {
            setLoading(true);
            load();
          }}
          className="mt-3 inline-flex items-center gap-1.5 rounded-md border border-zinc-700 px-3 py-1.5 text-xs hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Try again
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <section aria-labelledby="journal-multiverse">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="journal-multiverse" className="text-sm font-semibold text-zinc-100">
              Multiverse timeline
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Each thread branches off the main line. Settled threads rejoin it at Now; open
              needs run on as possible futures.
            </p>
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-400">
            {JOURNAL_CATEGORIES.map((c) => (
              <li key={c} className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: JOURNAL_CATEGORY_META[c].color }}
                />
                {JOURNAL_CATEGORY_META[c].label}
              </li>
            ))}
          </ul>
        </div>
        {layout && entries.length > 0 ? (
          <MultiverseChart layout={layout} onSelect={open} />
        ) : (
          <div className="rounded-xl border border-dashed border-zinc-800 p-8 text-center text-sm text-zinc-400">
            Add your first entry below and its thread will branch off the main line here.
          </div>
        )}
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        {JOURNAL_CATEGORIES.map((category) => {
          const meta = JOURNAL_CATEGORY_META[category];
          const list = entries.filter((e) => e.category === category);
          return (
            <div
              key={category}
              className={`rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 ${
                category === "reflection" ? "md:col-span-2" : ""
              }`}
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: meta.color }}
                  />
                  {meta.label}
                  <span className="font-normal text-zinc-500">{list.length}</span>
                </h2>
                <button
                  onClick={() => setDraft(newDraft(category))}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-800"
                >
                  <Plus className="h-3.5 w-3.5" /> Add
                </button>
              </div>
              {list.length === 0 ? (
                <p className="text-xs text-zinc-500">Nothing here yet.</p>
              ) : (
                <ul className="space-y-1.5">
                  {list.map((e) => (
                    <li key={e.id}>
                      <button
                        onClick={() => setDraft(draftFrom(e))}
                        className="w-full rounded-lg border border-transparent px-2.5 py-2 text-left hover:border-zinc-700 hover:bg-zinc-800/70"
                      >
                        <span className="flex items-start gap-2">
                          <span
                            className={`text-sm ${
                              e.resolvedAt ? "text-zinc-500 line-through" : "text-zinc-100"
                            }`}
                          >
                            {e.title}
                          </span>
                          {e.resolvedAt ? (
                            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          ) : null}
                        </span>
                        {e.body ? (
                          <span className="mt-0.5 block whitespace-pre-line text-xs text-zinc-400">
                            {e.body}
                          </span>
                        ) : null}
                        <span className="mt-1 block text-[11px] text-zinc-500">
                          {[e.thread, e.entryDate].filter(Boolean).join(" · ")}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </section>

      {draft ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-6"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !saving) setDraft(null);
          }}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label={draft.id ? "Edit journal entry" : "New journal entry"}
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && !saving) setDraft(null);
            }}
            className="max-h-[92vh] w-full overflow-y-auto rounded-t-2xl border border-zinc-800 bg-zinc-950 p-5 sm:max-w-lg sm:rounded-2xl"
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-zinc-100">
                {draft.id ? "Edit entry" : "New entry"}
              </h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setDraft(null)}
                className="rounded-md p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className={labelClass} htmlFor="journal-category">
                  Category
                </label>
                <select
                  id="journal-category"
                  className={fieldClass}
                  value={draft.category}
                  onChange={(e) =>
                    setDraft({ ...draft, category: e.target.value as JournalCategory })
                  }
                >
                  {JOURNAL_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {JOURNAL_CATEGORY_META[c].label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={labelClass} htmlFor="journal-title">
                  Entry
                </label>
                <input
                  id="journal-title"
                  autoFocus
                  className={fieldClass}
                  placeholder={JOURNAL_CATEGORY_META[draft.category].prompt}
                  maxLength={300}
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              </div>

              <div>
                <label className={labelClass} htmlFor="journal-body">
                  Details
                </label>
                <textarea
                  id="journal-body"
                  rows={4}
                  className={fieldClass}
                  placeholder="Anything worth remembering about it"
                  value={draft.body}
                  onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                {draft.category !== "reflection" ? (
                  <div>
                    <label className={labelClass} htmlFor="journal-thread">
                      Thread
                    </label>
                    <input
                      id="journal-thread"
                      list="journal-threads"
                      className={fieldClass}
                      placeholder="e.g. Family"
                      maxLength={80}
                      value={draft.thread}
                      onChange={(e) => setDraft({ ...draft, thread: e.target.value })}
                    />
                    <datalist id="journal-threads">
                      {threads.map((t) => (
                        <option key={t} value={t} />
                      ))}
                    </datalist>
                  </div>
                ) : null}
                <div>
                  <label className={labelClass} htmlFor="journal-date">
                    Date
                  </label>
                  <input
                    id="journal-date"
                    type="date"
                    required
                    className={fieldClass}
                    value={draft.entryDate}
                    onChange={(e) => setDraft({ ...draft, entryDate: e.target.value })}
                  />
                </div>
                {draft.category === "need_more" ? (
                  <div>
                    <label className={labelClass} htmlFor="journal-target">
                      Hoped for by
                    </label>
                    <input
                      id="journal-target"
                      type="date"
                      className={fieldClass}
                      value={draft.targetDate}
                      onChange={(e) => setDraft({ ...draft, targetDate: e.target.value })}
                    />
                  </div>
                ) : null}
              </div>

              <div>
                <label className={labelClass} htmlFor="journal-converges">
                  Feeds into
                </label>
                <select
                  id="journal-converges"
                  className={fieldClass}
                  value={draft.convergesTo}
                  onChange={(e) => setDraft({ ...draft, convergesTo: e.target.value })}
                >
                  <option value="">Nothing</option>
                  {entries
                    .filter((e) => e.id !== draft.id)
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.thread ? `${e.thread} — ` : ""}
                        {e.title}
                      </option>
                    ))}
                </select>
                <p className="mt-1 text-[11px] text-zinc-500">
                  Draws this entry converging into the one you pick.
                </p>
              </div>

              {draft.category === "need_more" ? (
                <label className="flex items-center gap-2 text-sm text-zinc-200">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-zinc-600 bg-zinc-900"
                    checked={draft.resolved}
                    onChange={(e) => setDraft({ ...draft, resolved: e.target.checked })}
                  />
                  This need has been met
                </label>
              ) : null}
            </div>

            <div className="mt-5 flex items-center justify-between">
              {draft.id ? (
                <button
                  type="button"
                  onClick={remove}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-red-400 hover:bg-red-500/10 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete
                </button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setDraft(null)}
                  disabled={saving}
                  className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-900 hover:bg-white disabled:opacity-50"
                >
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  Save
                </button>
              </div>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
