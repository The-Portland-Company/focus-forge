/**
 * Finds the passage(s) of an email (body, attachment text, attached notes) that
 * a request's client wording came from. Pure and bounded. It never guesses:
 * when nothing matches confidently it returns no ranges, so a wrong passage is
 * never marked.
 *
 * Method, in order:
 *  1. The whole wording as an exact normalized substring (case, quotes, dashes
 *     and whitespace folded), every occurrence (a note often appears under two
 *     headings).
 *  2. Otherwise the wording is split into fragments (sentence ends, " / ", ";",
 *     "..." and the ellipsis character), "a/b" alternatives are expanded, and
 *     each fragment is matched to its best source line by stemmed-token overlap
 *     (>= 3 shared significant tokens and >= 60% of the fragment's tokens).
 *     Identical lines tie and are all marked; different lines tying exactly are
 *     ambiguous and skipped.
 *
 * Cost: each section list is indexed once (lines, token sets, an inverted
 * index) and cached, as are results per wording, so a report with hundreds of
 * requests over long emails does near-linear work.
 */
export interface TextSection {
  text: string;
}
export interface HighlightRange {
  section: number;
  start: number;
  end: number;
}

const MAX_WORDING = 2000;
const MAX_FRAGMENTS = 16;
const MAX_ALTERNATIVES = 4;
const MIN_EXACT = 12;
const MAX_EXACT_HITS = 4;
const MAX_LINES_PER_FRAGMENT = 6;
const MIN_SHARED = 3;
const MIN_RECALL = 0.6;
/** Fragments with fewer significant tokens than this must overlap more, since few words match by chance. */
const SHORT_FRAGMENT = 5;
const MIN_RECALL_SHORT = 0.8;
const STOP = new Set(
  ("a an and are as at be been but by can do does for from has have had i if in is it its me my need needs of on or our so that the their them this to we was were will with you your should would could please also just then when where which what there here up out not into than too very about after before still really").split(" "),
);

/** Folds case, all quote characters to one, dashes, nbsp and whitespace; keeps an index map to the original. */
function normalizeWithMap(s: string): { norm: string; map: number[] } {
  let norm = "";
  const map: number[] = [];
  let lastSpace = true;
  for (let i = 0; i < s.length; i++) {
    let c = s[i];
    if (c === "‘" || c === "’" || c === "`" || c === "“" || c === "”" || c === '"') c = "'";
    else if (c === "–" || c === "—" || c === "−") c = "-";
    if (c === " " || /\s/.test(c)) {
      if (!lastSpace) {
        norm += " ";
        map.push(i);
        lastSpace = true;
      }
      continue;
    }
    norm += c.toLowerCase();
    map.push(i);
    lastSpace = false;
  }
  return { norm, map };
}

function stem(t: string): string {
  if (t.length > 5 && t.endsWith("ing")) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith("ed")) return t.slice(0, -2);
  if (t.length > 4 && t.endsWith("es")) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith("ly")) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1);
  return t;
}

function tokens(s: string): string[] {
  const raw = s.toLowerCase().replace(/[‘’]/g, "'").match(/[a-z0-9]+(?:'[a-z]+)?/g) ?? [];
  const out: string[] = [];
  for (let t of raw) {
    t = t.replace(/'s$/, "");
    if (t.length < 2 || STOP.has(t)) continue;
    out.push(stem(t));
  }
  return out;
}

function stripOuter(s: string): string {
  return s.trim().replace(/^["'\u201c\u2018\u2019\u201d]+|["'\u201d\u2019\u201c\u2018]+$/g, "").trim();
}

/** Sentence ends, " / ", ";", ellipses, bullets and line breaks. */
function splitFragments(wording: string): string[] {
  return wording
    .split(/\s*(?:…|\.{3})\s*|\s+\/\s+|\s*;\s*|\n+|\s+\|\s+|\s+[•·]\s+|(?<=[.!?])\s+(?=["'“‘(]?[A-Z0-9])/)
    .map(stripOuter)
    .filter((f) => f.length > 0)
    .slice(0, MAX_FRAGMENTS);
}

/** "workshop/exhibit" -> one variant per alternative, each remembering its distinguishing word. */
function expandAlternatives(fragment: string): Array<{ text: string; must: string | null }> {
  const m = /([A-Za-z][A-Za-z'-]*)\/([A-Za-z][A-Za-z'-]*)(?:\/([A-Za-z][A-Za-z'-]*))?/.exec(fragment);
  if (!m) return [{ text: fragment, must: null }];
  const alts = ([m[1], m[2], m[3]].filter(Boolean) as string[]).slice(0, MAX_ALTERNATIVES);
  return alts.map((a) => ({ text: fragment.replace(m[0], a), must: tokens(a)[0] ?? null }));
}

interface Line {
  section: number;
  start: number;
  end: number;
  size: number; // distinct significant tokens
  norm: string;
}
interface Index {
  sections: TextSection[];
  norms: Array<{ norm: string; map: number[] }>;
  lines: Line[];
  postings: Map<string, number[]>;
  cache: Map<string, HighlightRange[]>;
}

const indexes = new WeakMap<TextSection[], Index>();

function indexOf(sections: TextSection[]): Index {
  const hit = indexes.get(sections);
  if (hit && hit.sections.length === sections.length && hit.sections.every((s, i) => s === sections[i])) return hit;
  const norms = sections.map((s) => normalizeWithMap(s.text));
  const lines: Line[] = [];
  const postings = new Map<string, number[]>();
  sections.forEach((sec, s) => {
    const text = sec.text;
    let start = 0;
    for (let i = 0; i <= text.length; i++) {
      if (i === text.length || text.charCodeAt(i) === 10) {
        const slice = text.slice(start, i);
        if (slice.trim()) {
          const set = new Set(tokens(slice));
          const id = lines.length;
          lines.push({ section: s, start, end: i, size: set.size, norm: normalizeWithMap(slice).norm.trim() });
          for (const t of set) {
            const list = postings.get(t);
            if (list) list.push(id);
            else postings.set(t, [id]);
          }
        }
        start = i + 1;
      }
    }
  });
  const idx: Index = { sections: [...sections], norms, lines, postings, cache: new Map() };
  indexes.set(sections, idx);
  return idx;
}

function exactMatches(idx: Index, w: string): HighlightRange[] {
  const out: HighlightRange[] = [];
  for (let s = 0; s < idx.norms.length && out.length < MAX_EXACT_HITS; s++) {
    const { norm, map } = idx.norms[s];
    let from = 0;
    while (out.length < MAX_EXACT_HITS) {
      const at = norm.indexOf(w, from);
      if (at < 0) break;
      out.push({ section: s, start: map[at], end: map[at + w.length - 1] + 1 });
      from = at + w.length;
    }
  }
  return out;
}

function bestLines(idx: Index, fragment: string, must: string | null): number[] {
  const ft = [...new Set(tokens(fragment))];
  if (ft.length < MIN_SHARED) return [];
  const hits = new Map<number, number>();
  for (const t of ft) for (const id of idx.postings.get(t) ?? []) hits.set(id, (hits.get(id) ?? 0) + 1);
  let bestRecall = 0;
  let bestHits = 0;
  let best: number[] = [];
  const minRecall = ft.length < SHORT_FRAGMENT ? MIN_RECALL_SHORT : MIN_RECALL;
  const required = must ? new Set(idx.postings.get(must) ?? []) : null;
  for (const [id, h] of hits) {
    if (required && !required.has(id)) continue;
    const recall = h / ft.length;
    if (h < MIN_SHARED || recall < minRecall - 1e-9) continue;
    if (recall > bestRecall + 1e-9 || (Math.abs(recall - bestRecall) <= 1e-9 && h > bestHits)) {
      bestRecall = recall;
      bestHits = h;
      best = [id];
    } else if (Math.abs(recall - bestRecall) <= 1e-9 && h === bestHits) {
      best.push(id);
    }
  }
  if (best.length <= 1) return best;
  // Ties: identical lines (the same note under two headings) are all genuine;
  // different lines tying exactly is ambiguous, so mark nothing.
  const first = idx.lines[best[0]].norm;
  return best.every((id) => idx.lines[id].norm === first) ? best.slice(0, MAX_LINES_PER_FRAGMENT) : [];
}

/** Returns non-overlapping ranges sorted by section then position. */
export function findHighlights(sections: TextSection[], wordingRaw: string | null | undefined): HighlightRange[] {
  const wording = stripOuter(String(wordingRaw ?? "").slice(0, MAX_WORDING));
  if (!wording || sections.length === 0) return [];
  const idx = indexOf(sections);
  const cached = idx.cache.get(wording);
  if (cached) return cached;

  let result: HighlightRange[] = [];
  const w = normalizeWithMap(wording).norm.trim();
  const exact = w.length >= MIN_EXACT && w.includes(" ") ? exactMatches(idx, w) : [];
  if (exact.length > 0) {
    result = exact;
  } else {
    const seen = new Set<number>();
    for (const fragment of splitFragments(wording)) {
      for (const alt of expandAlternatives(fragment)) {
        // A fragment that is itself an exact substring marks just that text.
        const fw = normalizeWithMap(alt.text).norm.trim();
        const ex = fw.length >= MIN_EXACT && fw.includes(" ") ? exactMatches(idx, fw) : [];
        if (ex.length > 0) {
          for (const r of ex) {
            const line = idx.lines.findIndex((l) => l.section === r.section && l.start <= r.start && r.start < l.end);
            if (line >= 0) seen.add(line);
          }
          continue;
        }
        for (const id of bestLines(idx, alt.text, alt.must)) seen.add(id);
      }
    }
    result = [...seen].map((id) => ({ section: idx.lines[id].section, start: idx.lines[id].start, end: idx.lines[id].end }));
  }
  result.sort((a, b) => a.section - b.section || a.start - b.start);
  idx.cache.set(wording, result);
  if (idx.cache.size > 2000) idx.cache.clear();
  return result;
}
