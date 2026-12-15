import { test } from "node:test";
import assert from "node:assert/strict";
import { findHighlights } from "../client-report/highlight";
import { docxXmlToText } from "../client-report/docx";
import { REQUESTS } from "./fixtures/client-report-library-notes";

function matched(n: number): string[] {
  const r = REQUESTS.find((x) => x.n === n)!;
  return findHighlights([{ text: r.notes }], r.wording).map((h) => r.notes.slice(h.start, h.end).replace(/^• /, ""));
}

/** Request -> the note lines (start of each) that genuinely are its source. Anything else is a false positive. */
const EXPECTED: Record<number, string[]> = {
  1: ["Overdue fines keep adding up"],
  2: ["Add a renewal button"],
  3: ["Booking a study room twice"],
  4: ["Renaming a saved reading list", "Make sure the rename replaces", "Renaming a saved shelf leaves", "Make sure the rename replaces"],
  5: ["Filter results by author/genre/year"],
  6: ["Show cover thumbnails"],
  7: ["Remove the grey banner"],
  8: ["Remove the extra footer"],
  9: ["Export the monthly loan totals"],
  10: ["Display opening hours"],
  11: ["Printing a loan slip fails", "Printing a loan slip fails"],
  12: [],
};

test("sample notes: every request that is in the notes is highlighted, none wrongly", () => {
  let highlighted = 0;
  for (const r of REQUESTS) {
    const got = matched(r.n);
    const want = EXPECTED[r.n];
    if (got.length) highlighted++;
    assert.equal(got.length, want.length, `#${r.n}: ${JSON.stringify(got)}`);
    want.forEach((w, i) => assert.ok(got[i].startsWith(w), `#${r.n} line ${i}: ${got[i]}`));
  }
  assert.equal(highlighted, 11);
});

test("short fragments need 80% overlap: a loosely similar line is not marked", () => {
  const notes = REQUESTS[0].notes;
  // shares add, cancel, option with "Add a cancel link to the options menu" (3 of 4 tokens): not enough for a short fragment
  assert.deepEqual(findHighlights([{ text: notes }], "Please add a cancel option for members"), []);
  // the same overlap in a longer fragment (3 of 5 tokens) is still accepted
  assert.equal(findHighlights([{ text: notes }], "Please add a cancel option for members menu").length, 1);
});

test("alternatives a/b are matched separately and need their own word", () => {
  const notes = "- Renaming a saved workshop leaves the old title on the poster\n- Renaming an exhibit keeps the old title on the poster wall";
  const r = findHighlights([{ text: notes }], "Renaming a saved workshop/exhibit leaves the old title on the poster");
  assert.equal(r.length, 2);
});

test("sentence ends and ellipses split a wording into fragments", () => {
  const notes = "- The print button is missing on the loans page\n- Totally different line about gift cards and parking\n- Please make the member list sortable by name";
  const r = findHighlights([{ text: notes }], "The print button is missing on loans page. Make the member list sortable by name...");
  assert.equal(r.length, 2);
});

test("a single shared topic word never marks (needs 3 significant tokens)", () => {
  assert.deepEqual(findHighlights([{ text: "- budget numbers are wrong" }], "Please check the budget"), []);
});

test("matching is cached per section list and stays fast on large emails", () => {
  const text = Array.from({ length: 3000 }, (_, i) => `- line ${i} about topic${i % 50} widget handling and reports`).join("\n");
  const sections = [{ text }];
  const t0 = Date.now();
  for (let i = 0; i < 200; i++) findHighlights(sections, `Request ${i}: widget handling for topic${i % 50} reports line ${i}`);
  // repeat calls hit the cache
  for (let i = 0; i < 200; i++) findHighlights(sections, `Request ${i}: widget handling for topic${i % 50} reports line ${i}`);
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0}ms`);
});

test("docx xml scan is linear on hostile input", () => {
  const t0 = Date.now();
  docxXmlToText("<w:p ".repeat(200000));
  docxXmlToText("<w:p><w:t>".repeat(100000));
  docxXmlToText("<w:p><w:t x".repeat(100000));
  docxXmlToText(("<w:p>" + "<w:t>a".repeat(10)).repeat(20000));
  docxXmlToText("<".repeat(500000));
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0}ms`);
  assert.equal(docxXmlToText("<w:p><w:numPr/><w:r><w:t>One</w:t></w:r></w:p><w:p><w:r><w:t>Two</w:t><w:tab/><w:t>x</w:t></w:r></w:p>"), "- One\nTwo x");
});

test("docx caps: the token cap and the text cap really bound the work", () => {
  const many = "<w:p><w:t>a</w:t></w:p>".repeat(100_000); // 300k tags, cap is 200k
  const lines = docxXmlToText(many).split("\n").length;
  assert.ok(lines > 1000 && lines < 100_000, `lines ${lines}`);
  const big = ("<w:p><w:t>" + "x".repeat(2000) + "</w:t></w:p>").repeat(500); // 1M chars, cap is 400k
  const out = docxXmlToText(big);
  assert.ok(out.length > 100_000 && out.length < 410_000, `chars ${out.length}`);
});
