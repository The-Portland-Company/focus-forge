/**
 * Finds the passage of an email (body and attachment text) that a request's
 * client wording came from. Pure and bounded. It never guesses: when nothing
 * matches confidently it returns no ranges, so a wrong passage is never marked.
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
const MAX_FRAGMENTS = 12;
const MIN_EXACT = 12;
const STOP = new Set(
  "a an and are as at be but by can do for from has have i if in is it its me my need of on or our so that the their them this to we was were will with you your should would could please also just then when where which".split(" "),
);

/** Lowercase, curly quotes/dashes folded, whitespace collapsed; keeps an index map to the original. */
function normalizeWithMap(s: string): { norm: string; map: number[] } {
  let norm = "";
  const map: number[] = [];
  let lastSpace = true;
  for (let i = 0; i < s.length; i++) {
    let c = s[i];
    if (c === "‘" || c === "’" || c === "`") c = "'";
    else if (c === "“" || c === "”") c = '"';
    else if (c === "–" || c === "—" || c === "−") c = "-";
    else if (c === " ") c = " ";
    if (/\s/.test(c)) {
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

function stripOuter(s: string): string {
  return s.trim().replace(/^["'“‘]+|["'”’]+$/g, "").trim();
}

function tokens(s: string): string[] {
  return (s.toLowerCase().replace(/[‘’]/g, "'").match(/[a-z0-9]+(?:'[a-z]+)?/g) ?? [])
    .map((t) => t.replace(/'s$/, "").replace(/(?<=[a-z]{3})s$/, ""))
    .filter((t) => t.length > 1 && !STOP.has(t));
}

function splitFragments(wording: string): string[] {
  return wording
    .split(/\s+\/\s+|\s*;\s*|\n+|\s+\|\s+|\s+[•·]\s+|\s+-\s+(?=[A-Z])/)
    .map(stripOuter)
    .filter((f) => f.length > 0)
    .slice(0, MAX_FRAGMENTS);
}

function lineRanges(text: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || text[i] === "\n") {
      if (text.slice(start, i).trim()) out.push({ start, end: i });
      start = i + 1;
    }
  }
  return out;
}

/** Returns non-overlapping, sorted ranges (per section) to mark. */
export function findHighlights(sections: TextSection[], wordingRaw: string | null | undefined): HighlightRange[] {
  const wording = stripOuter(String(wordingRaw ?? "").slice(0, MAX_WORDING));
  if (!wording) return [];

  // 1. Exact normalized substring (whole wording), first section/occurrence.
  const w = normalizeWithMap(wording).norm.trim();
  if (w.length >= MIN_EXACT && w.includes(" ")) {
    for (let s = 0; s < sections.length; s++) {
      const { norm, map } = normalizeWithMap(sections[s].text);
      const at = norm.indexOf(w);
      if (at >= 0) {
        const start = map[at];
        const end = map[at + w.length - 1] + 1;
        return [{ section: s, start, end }];
      }
    }
  }

  // 2. Per fragment: the single best line by token overlap, above a threshold.
  const found: HighlightRange[] = [];
  const seen = new Set<string>();
  const lines = sections.map((sec) => lineRanges(sec.text));
  const lineTokens = lines.map((ls, s) => ls.map((r) => new Set(tokens(sections[s].text.slice(r.start, r.end)))));
  for (const fragment of splitFragments(wording)) {
    const ft = [...new Set(tokens(fragment))];
    if (ft.length < 2) continue;
    let best = -1;
    let bestScore = 0;
    let bestSec = -1;
    let bestIdx = -1;
    let tied = false;
    for (let s = 0; s < sections.length; s++) {
      for (let i = 0; i < lines[s].length; i++) {
        const lt = lineTokens[s][i];
        let hit = 0;
        for (const t of ft) if (lt.has(t)) hit++;
        const recall = hit / ft.length;
        if (hit < Math.min(3, ft.length) || recall < 0.7) continue;
        // Prefer higher recall, then the tighter (shorter) line.
        const score = recall - lt.size / 10_000;
        if (score > bestScore + 1e-9) {
          best = hit;
          bestScore = score;
          bestSec = s;
          bestIdx = i;
          tied = false;
        } else if (Math.abs(score - bestScore) <= 1e-9 && best >= 0) {
          tied = true;
        }
      }
    }
    if (bestSec < 0 || tied) continue; // not confident: mark nothing for this fragment
    const r = lines[bestSec][bestIdx];
    const key = `${bestSec}:${r.start}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ section: bestSec, start: r.start, end: r.end });
  }
  return found.sort((a, b) => a.section - b.section || a.start - b.start);
}
