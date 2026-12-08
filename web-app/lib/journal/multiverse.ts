// Multiverse timeline layout for the Journal.
//
// One main line (the "prime" timeline) runs left to right. Every thread is a
// branch that diverges from it at the thread's first entry and runs in its
// own lane. Left of NOW is what is already true; right of NOW are possible
// futures (open needs), drawn dashed.
//
//   - A thread with no open needs is settled: it converges back into the
//     prime line at NOW.
//   - A thread with open needs stays diverged into the future.
//   - An entry that feeds another entry (convergesTo) draws a link between
//     the two; when the last node of a thread feeds a later node in another
//     thread, the whole branch merges into that thread there.
//   - Reflections sit on the prime line itself.
//
// Pure and deterministic: the server computes it once and the web page and the
// iOS app both just draw the returned segments (each segment is a cubic curve
// with horizontal tangents at both ends, or a straight line when level).
import type { JournalCategory, JournalEntry } from "./types";

export type Point = { x: number; y: number };

export type MultiverseSegment = { from: Point; to: Point; dashed: boolean };

export type MultiverseThread = {
  name: string;
  color: string;
  /** 0 = prime line, negative = above, positive = below. */
  lane: number;
  y: number;
  /** True when the branch has converged back into the prime line. */
  settled: boolean;
  segments: MultiverseSegment[];
};

export type MultiverseNode = {
  id: string;
  x: number;
  y: number;
  category: JournalCategory;
  title: string;
  thread: string;
  color: string;
  /** An open need — a possible future, right of NOW. */
  future: boolean;
  /** Label sits above the node (true) or below it (false). */
  labelAbove: boolean;
};

export type MultiverseLink = {
  fromId: string;
  toId: string;
  from: Point;
  to: Point;
  color: string;
  dashed: boolean;
  /** The source thread ends here by merging into the target thread. */
  merge: boolean;
};

export type MultiverseMarker = { x: number; label: string };

export type MultiverseLayout = {
  width: number;
  height: number;
  primeY: number;
  nowX: number;
  prime: MultiverseSegment[];
  threads: MultiverseThread[];
  nodes: MultiverseNode[];
  links: MultiverseLink[];
  markers: MultiverseMarker[];
};

export const MULTIVERSE_COLORS = [
  "#a78bfa",
  "#38bdf8",
  "#f472b6",
  "#fb923c",
  "#4ade80",
  "#facc15",
  "#2dd4bf",
  "#f87171",
] as const;

const PRIME_COLOR = "#e4e4e7";
const GUTTER = 150; // left gutter that holds the thread names
const COL_W = 176;
const LANE_H = 92;
const PAD_RIGHT = 70;
const PAD_Y = 64;
const PRIME_THREAD = "\u0000prime";

const isFuture = (e: JournalEntry) =>
  e.category === "need_more" && !e.resolvedAt;

const bySequence = (a: JournalEntry, b: JournalEntry) =>
  a.order - b.order ||
  a.createdAt.localeCompare(b.createdAt) ||
  a.id.localeCompare(b.id);

const threadKey = (e: JournalEntry) =>
  e.category === "reflection" ? PRIME_THREAD : e.thread.trim() || "General";

/** Lanes fan out from the prime line: -1, +1, -2, +2, … */
const laneFor = (index: number) => {
  const depth = Math.floor(index / 2) + 1;
  return index % 2 === 0 ? -depth : depth;
};

const formatDay = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  return `${months[m - 1]} ${d}, ${y}`;
};

export function buildMultiverseLayout(entries: JournalEntry[]): MultiverseLayout {
  const byId = new Map(entries.map((e) => [e.id, e]));

  // Thread order = order of first appearance; reflections live on the prime line.
  const ordered = [...entries].sort(
    (a, b) => a.entryDate.localeCompare(b.entryDate) || bySequence(a, b),
  );
  const threadNames: string[] = [];
  for (const e of ordered) {
    const key = threadKey(e);
    if (key !== PRIME_THREAD && !threadNames.includes(key)) threadNames.push(key);
  }
  const laneOf = new Map<string, number>([[PRIME_THREAD, 0]]);
  threadNames.forEach((name, i) => laneOf.set(name, laneFor(i)));

  // ---- Columns -----------------------------------------------------------
  // Present zone: one block of columns per date; inside a block each thread's
  // entries run in sequence and different threads run in parallel.
  const col = new Map<string, number>();
  const markers: { col: number; label: string }[] = [];
  let cursor = 1; // column 0 is the origin of the prime line

  const present = ordered.filter((e) => !isFuture(e));
  const dates = [...new Set(present.map((e) => e.entryDate))].sort();
  for (const date of dates) {
    const counts = new Map<string, number>();
    for (const e of present.filter((p) => p.entryDate === date)) {
      const key = threadKey(e);
      const n = counts.get(key) ?? 0;
      col.set(e.id, cursor + n);
      counts.set(key, n + 1);
    }
    markers.push({ col: cursor, label: formatDay(date) });
    cursor += Math.max(1, ...counts.values());
  }

  const nowCol = cursor;

  // Future zone: open needs, per thread in sequence, after NOW.
  const future = entries.filter(isFuture).sort(
    (a, b) =>
      (a.targetDate ?? "9999").localeCompare(b.targetDate ?? "9999") ||
      bySequence(a, b),
  );
  const futureByThread = new Map<string, JournalEntry[]>();
  for (const e of future) {
    const key = threadKey(e);
    futureByThread.set(key, [...(futureByThread.get(key) ?? []), e]);
  }
  for (const list of futureByThread.values()) {
    list.forEach((e, i) => col.set(e.id, nowCol + 1 + i));
  }

  // A future node that is fed by another future node must sit to its right.
  // Relax until stable; the pass cap makes a cycle of links harmless.
  for (let pass = 0; pass < entries.length; pass++) {
    let moved = false;
    for (const e of future) {
      const target = e.convergesTo ? byId.get(e.convergesTo) : undefined;
      if (!target || !isFuture(target) || target.id === e.id) continue;
      const need = col.get(e.id)! + 1;
      if (col.get(target.id)! >= need) continue;
      // Push the target, and everything after it in its thread, to the right.
      const list = futureByThread.get(threadKey(target)) ?? [];
      let next = need;
      for (const t of list.slice(list.indexOf(target))) {
        if (col.get(t.id)! < next) col.set(t.id, next);
        next = col.get(t.id)! + 1;
      }
      moved = true;
    }
    if (!moved) break;
  }

  const lastFutureCol = Math.max(nowCol, ...future.map((e) => col.get(e.id)!));
  const endCol = lastFutureCol + 1;

  // ---- Geometry ----------------------------------------------------------
  const lanes = [...laneOf.values()];
  const minLane = Math.min(0, ...lanes);
  const maxLane = Math.max(0, ...lanes);
  const primeY = PAD_Y + -minLane * LANE_H;
  const x = (c: number) => GUTTER + c * COL_W;
  const y = (lane: number) => primeY + lane * LANE_H;
  const width = x(endCol) + PAD_RIGHT;
  const height = primeY + maxLane * LANE_H + PAD_Y;
  const nowX = x(nowCol);

  const colorOf = (name: string) =>
    name === PRIME_THREAD
      ? PRIME_COLOR
      : MULTIVERSE_COLORS[threadNames.indexOf(name) % MULTIVERSE_COLORS.length];

  const nodes: MultiverseNode[] = entries.map((e) => {
    const key = threadKey(e);
    const lane = laneOf.get(key) ?? 0;
    return {
      id: e.id,
      x: x(col.get(e.id) ?? 0),
      y: y(lane),
      category: e.category,
      title: e.title,
      thread: key === PRIME_THREAD ? "" : key,
      color: colorOf(key),
      future: isFuture(e),
      labelAbove: lane <= 0,
    };
  });
  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  // ---- Links -------------------------------------------------------------
  // A link from the LAST node of a thread forward into another thread is a
  // merge: that branch ends there instead of trailing off on its own.
  const mergedThreads = new Set<string>();
  const links: MultiverseLink[] = [];
  for (const e of entries) {
    const target = e.convergesTo ? byId.get(e.convergesTo) : undefined;
    if (!target || target.id === e.id) continue;
    const from = nodeById.get(e.id)!;
    const to = nodeById.get(target.id)!;
    const key = threadKey(e);
    const threadEntries = entries.filter((o) => threadKey(o) === key);
    const isLast = threadEntries.every(
      (o) => (col.get(o.id) ?? 0) <= (col.get(e.id) ?? 0),
    );
    const merge =
      key !== PRIME_THREAD &&
      threadKey(target) !== key &&
      isLast &&
      to.x > from.x;
    if (merge) mergedThreads.add(key);
    links.push({
      fromId: e.id,
      toId: target.id,
      from: { x: from.x, y: from.y },
      to: { x: to.x, y: to.y },
      color: from.color,
      dashed: from.future || to.future,
      merge,
    });
  }

  // ---- Thread branches ---------------------------------------------------
  const threads: MultiverseThread[] = threadNames.map((name) => {
    const lane = laneOf.get(name)!;
    const ly = y(lane);
    const mine = entries.filter((e) => threadKey(e) === name);
    const cols = mine.map((e) => col.get(e.id)!);
    const firstCol = Math.min(...cols);
    const lastCol = Math.max(...cols);
    const hasFuture = mine.some(isFuture);
    const startsInFuture = firstCol > nowCol;
    const segments: MultiverseSegment[] = [];
    const at = (c: number, yy: number): Point => ({ x: x(c), y: yy });

    // Diverge from the prime line one column before the first entry.
    segments.push({
      from: at(firstCol - 1, primeY),
      to: at(firstCol, ly),
      dashed: startsInFuture,
    });

    if (!hasFuture) {
      // Settled: run to the column before NOW, then converge into the prime line.
      if (lastCol < nowCol - 1) {
        segments.push({ from: at(firstCol, ly), to: at(nowCol - 1, ly), dashed: false });
      } else if (lastCol > firstCol) {
        segments.push({ from: at(firstCol, ly), to: at(lastCol, ly), dashed: false });
      }
      segments.push({
        from: at(Math.max(lastCol, nowCol - 1), ly),
        to: at(Math.max(lastCol, nowCol - 1) + 1, primeY),
        dashed: false,
      });
    } else {
      if (!startsInFuture) {
        segments.push({ from: at(firstCol, ly), to: at(nowCol, ly), dashed: false });
      }
      const dashedFrom = startsInFuture ? firstCol : nowCol;
      // A merged branch stops at its last node; otherwise it trails off open-ended.
      const dashedTo = mergedThreads.has(name) ? lastCol : endCol;
      if (dashedTo > dashedFrom) {
        segments.push({ from: at(dashedFrom, ly), to: at(dashedTo, ly), dashed: true });
      }
    }

    return {
      name,
      color: colorOf(name),
      lane,
      y: ly,
      settled: !hasFuture,
      segments,
    };
  });

  return {
    width,
    height,
    primeY,
    nowX,
    prime: [
      { from: { x: x(0), y: primeY }, to: { x: nowX, y: primeY }, dashed: false },
      { from: { x: nowX, y: primeY }, to: { x: x(endCol), y: primeY }, dashed: true },
    ],
    threads,
    nodes,
    links,
    markers: [
      ...markers.map((m) => ({ x: x(m.col), label: m.label })),
      { x: nowX, label: "Now" },
      ...(future.length > 0
        ? [{ x: x(nowCol + 1), label: "Possible futures" }]
        : []),
    ],
  };
}
