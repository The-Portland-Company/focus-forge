// Journal — shared types for the web page, the API routes, the MCP tools and
// the Multiverse layout. Pure data, safe to import from client components.

export const JOURNAL_CATEGORIES = [
  "enjoy",
  "dont_enjoy",
  "dont_mind",
  "need_more",
  "reflection",
] as const;

export type JournalCategory = (typeof JOURNAL_CATEGORIES)[number];

export const JOURNAL_CATEGORY_META: Record<
  JournalCategory,
  { label: string; prompt: string; color: string }
> = {
  enjoy: {
    label: "What I enjoy",
    prompt: "Something you enjoy",
    color: "#34d399",
  },
  dont_enjoy: {
    label: "What I don't enjoy",
    prompt: "Something you don't enjoy doing",
    color: "#f87171",
  },
  dont_mind: {
    label: "What I don't mind",
    prompt: "Something you don't mind",
    color: "#a1a1aa",
  },
  need_more: {
    label: "What I need more of",
    prompt: "Something you need more of",
    color: "#fbbf24",
  },
  reflection: {
    label: "Reflections",
    prompt: "A thought for today",
    color: "#60a5fa",
  },
};

export const isJournalCategory = (value: unknown): value is JournalCategory =>
  typeof value === "string" &&
  (JOURNAL_CATEGORIES as readonly string[]).includes(value);

export type JournalEntry = {
  id: string;
  category: JournalCategory;
  /** Theme / branch name on the Multiverse timeline ("" = no thread). */
  thread: string;
  title: string;
  body: string;
  /** YYYY-MM-DD */
  entryDate: string;
  /** YYYY-MM-DD — when an open need is hoped to land. */
  targetDate: string | null;
  /** ISO timestamp — set when a need has been met. */
  resolvedAt: string | null;
  /** Id of the entry this one feeds into. */
  convergesTo: string | null;
  order: number;
  createdAt: string;
  updatedAt: string;
};

export type JournalEntryInput = {
  category?: unknown;
  thread?: unknown;
  title?: unknown;
  body?: unknown;
  entryDate?: unknown;
  targetDate?: unknown;
  resolved?: unknown;
  convergesTo?: unknown;
  order?: unknown;
};
