import test from "node:test";
import assert from "node:assert/strict";
import { buildMultiverseLayout } from "../journal/multiverse";
import type { JournalEntry } from "../journal/types";

let seq = 0;
const entry = (over: Partial<JournalEntry> & { id: string }): JournalEntry => ({
  category: "enjoy",
  thread: "Family",
  title: over.id,
  body: "",
  entryDate: "2026-12-08",
  targetDate: null,
  resolvedAt: null,
  convergesTo: null,
  order: seq++,
  createdAt: "2026-12-08T00:00:00Z",
  updatedAt: "2026-12-08T00:00:00Z",
  ...over,
});

test("an empty journal is just the prime line", () => {
  const layout = buildMultiverseLayout([]);
  assert.equal(layout.threads.length, 0);
  assert.equal(layout.nodes.length, 0);
  assert.equal(layout.prime.length, 2);
  assert.ok(layout.width > 0 && layout.height > 0);
});

test("threads diverge from the prime line into lanes on both sides", () => {
  const layout = buildMultiverseLayout([
    entry({ id: "a", thread: "Family" }),
    entry({ id: "b", thread: "Sales" }),
    entry({ id: "c", thread: "Outdoors" }),
  ]);
  assert.deepEqual(layout.threads.map((t) => t.lane), [-1, 1, -2]);
  for (const thread of layout.threads) {
    assert.equal(thread.segments[0].from.y, layout.primeY, "starts on the prime line");
    assert.equal(thread.segments[0].to.y, thread.y, "diverges to its lane");
  }
});

test("a thread with no open needs converges back into the prime line at NOW", () => {
  const layout = buildMultiverseLayout([
    entry({ id: "a", thread: "Family" }),
    entry({ id: "b", thread: "Family" }),
  ]);
  const [family] = layout.threads;
  assert.equal(family.settled, true);
  const last = family.segments[family.segments.length - 1];
  assert.deepEqual(last.to, { x: layout.nowX, y: layout.primeY });
  assert.ok(family.segments.every((s) => !s.dashed));
});

test("an open need is a dashed possible future to the right of NOW", () => {
  const layout = buildMultiverseLayout([
    entry({ id: "a", thread: "Sales" }),
    entry({ id: "n", thread: "Sales", category: "need_more" }),
  ]);
  const [sales] = layout.threads;
  assert.equal(sales.settled, false);
  const need = layout.nodes.find((n) => n.id === "n")!;
  assert.equal(need.future, true);
  assert.ok(need.x > layout.nowX);
  assert.ok(sales.segments.some((s) => s.dashed && s.from.x === layout.nowX));
});

test("resolving a need folds it into the past and settles the thread", () => {
  const layout = buildMultiverseLayout([
    entry({ id: "a", thread: "Sales" }),
    entry({
      id: "n",
      thread: "Sales",
      category: "need_more",
      resolvedAt: "2026-12-09T00:00:00Z",
    }),
  ]);
  assert.equal(layout.threads[0].settled, true);
  assert.ok(layout.nodes.every((n) => !n.future && n.x < layout.nowX));
});

test("a need that feeds a need in another thread merges the branch there", () => {
  const layout = buildMultiverseLayout([
    entry({ id: "tiny", thread: "Tiny Homes" }),
    entry({ id: "sales", thread: "Sales" }),
    entry({ id: "rv", thread: "Tiny Homes", category: "need_more" }),
    entry({ id: "funding", thread: "Tiny Homes", category: "need_more" }),
    entry({ id: "agents", thread: "Sales", category: "need_more", convergesTo: "more" }),
    entry({ id: "more", thread: "Sales", category: "need_more", convergesTo: "funding" }),
  ]);
  const pos = Object.fromEntries(layout.nodes.map((n) => [n.id, n]));
  assert.ok(pos.more.x > pos.agents.x, "fed node sits to the right of its feeder");
  assert.ok(pos.funding.x > pos.more.x, "merge target sits to the right of the merging node");

  const merge = layout.links.find((l) => l.fromId === "more")!;
  assert.equal(merge.merge, true);
  assert.equal(layout.links.find((l) => l.fromId === "agents")!.merge, false);

  const sales = layout.threads.find((t) => t.name === "Sales")!;
  const tiny = layout.threads.find((t) => t.name === "Tiny Homes")!;
  const reach = (t: typeof sales) => Math.max(...t.segments.map((s) => s.to.x));
  assert.equal(reach(sales), pos.more.x, "merged branch stops at its last node");
  assert.ok(reach(tiny) > pos.funding.x, "the surviving branch runs on");
});

test("reflections sit on the prime line and a link cycle cannot hang the layout", () => {
  const layout = buildMultiverseLayout([
    entry({ id: "r", category: "reflection", thread: "" }),
    entry({ id: "x", thread: "A", category: "need_more", convergesTo: "y" }),
    entry({ id: "y", thread: "B", category: "need_more", convergesTo: "x" }),
  ]);
  assert.equal(layout.nodes.find((n) => n.id === "r")!.y, layout.primeY);
  assert.equal(layout.threads.length, 2);
  assert.ok(Number.isFinite(layout.width));
});
