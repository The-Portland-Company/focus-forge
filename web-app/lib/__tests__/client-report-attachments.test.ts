/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { deflateRawSync } from "node:zlib";
import { extractDocxText, docxXmlToText, readZipEntry, DOCX_LIMITS } from "../client-report/docx";
import { findHighlights } from "../client-report/highlight";
import { parseSourceText } from "../client-report/parse";
import { buildReport, loadClientReport, attachmentsFromMetadata, scrubPlainText } from "../client-report/build";
import { renderReportHtml } from "../client-report/render";

const T = "d9a6205a-18ea-4f02-be01-c8cda6ed6add";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const para = (t: string, list = false) =>
  `<w:p>${list ? "<w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/></w:numPr></w:pPr>" : ""}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const docXml = (body: string) => `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`;
async function docx(xml: string, extra: Record<string, string> = {}): Promise<Buffer> {
  const z = new JSZip();
  z.file("[Content_Types].xml", "<Types/>");
  z.file("word/document.xml", xml);
  for (const [k, v] of Object.entries(extra)) z.file(k, v);
  return z.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

// ---- docx extraction ---------------------------------------------------------

test("docx: paragraphs and list items become plain lines; entities decoded; tabs and breaks handled", async () => {
  const buf = await docx(docXml(
    para("12.12.26 Notes") + para("Pricing &amp; plans &lt;b&gt;", true) + para("Second bullet", true) + "<w:p/>" +
    `<w:p><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t><w:br/><w:t>c</w:t></w:r></w:p>` + para("&#x41;&#66;"),
  ));
  const r = extractDocxText(buf)!;
  assert.equal(r.truncated, false);
  assert.equal(r.text, "12.12.26 Notes\n- Pricing & plans <b>\n- Second bullet\n\na b c\nAB");
});

test("docx: malformed input returns null instead of throwing", async () => {
  for (const bad of [Buffer.alloc(0), Buffer.from("not a zip at all"), Buffer.from("PK\x05\x06" + "\0".repeat(18)), Buffer.alloc(100, 0x50)]) {
    assert.equal(extractDocxText(bad), null);
  }
  const good = await docx(docXml(para("hello")));
  assert.equal(extractDocxText(good.subarray(0, good.length - 30)), null); // truncated zip
  const noDoc = new JSZip();
  noDoc.file("other.txt", "x");
  assert.equal(extractDocxText(await noDoc.generateAsync({ type: "nodebuffer" })), null);
  assert.equal(extractDocxText(null), null);
});

test("docx: encrypted entries and absurd entry counts are refused", async () => {
  const good = await docx(docXml(para("hello")));
  const enc = Buffer.from(good);
  const eocd = enc.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const cd = enc.readUInt32LE(eocd + 16);
  enc.writeUInt16LE(enc.readUInt16LE(cd + 8) | 1, cd + 8); // set the encrypted flag on the first entry
  // find the entry for document.xml and flag it (first entries are small; flag every entry)
  let p = cd;
  while (enc.readUInt32LE(p) === 0x02014b50) {
    enc.writeUInt16LE(enc.readUInt16LE(p + 8) | 1, p + 8);
    p += 46 + enc.readUInt16LE(p + 28) + enc.readUInt16LE(p + 30) + enc.readUInt16LE(p + 32);
  }
  assert.equal(extractDocxText(enc), null);
  const many = Buffer.from(good);
  many.writeUInt16LE(DOCX_LIMITS.maxEntries + 1, eocd + 10);
  assert.equal(extractDocxText(many), null);
});

test("docx: zip bomb is rejected by declared size, by lying header, and by compressed size", async () => {
  // Honest header: 9 MB of one character compresses to ~9 KB but declares 9 MB.
  const big = docXml(para("a".repeat(9 * 1024 * 1024)));
  const bomb = await docx(big);
  assert.ok(bomb.length < 100_000, "bomb is tiny compressed");
  assert.equal(extractDocxText(bomb), null);
  // Lying header: declared 100 bytes, really 9 MB. The inflate cap still stops it.
  const lie = Buffer.from(bomb);
  const eocd = lie.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = lie.readUInt32LE(eocd + 16);
  while (lie.readUInt32LE(p) === 0x02014b50) {
    const name = lie.toString("utf8", p + 46, p + 46 + lie.readUInt16LE(p + 28));
    if (name === "word/document.xml") lie.writeUInt32LE(100, p + 24);
    p += 46 + lie.readUInt16LE(p + 28) + lie.readUInt16LE(p + 30) + lie.readUInt16LE(p + 32);
  }
  assert.equal(extractDocxText(lie), null);
  assert.equal(readZipEntry(lie, "word/document.xml", 1024, 10), null);
  // Over the compressed cap.
  assert.equal(extractDocxText(Buffer.alloc(DOCX_LIMITS.maxCompressed + 1, 1)), null);
  // Sanity: deflate helper is what the bomb used
  assert.ok(deflateRawSync(Buffer.from("x")).length > 0);
});

test("docx: long text is cut at a line boundary and flagged", async () => {
  const lines = Array.from({ length: 4000 }, (_, i) => para(`Line number ${i} with some padding text`)).join("");
  const r = extractDocxText(await docx(docXml(lines)))!;
  assert.equal(r.truncated, true);
  assert.ok(r.text.length <= DOCX_LIMITS.maxText);
  assert.match(r.text, /Line number 1 with/);
  assert.doesNotMatch(r.text, /\n$/);
});

test("docx: hostile xml (script, entities, external refs) yields inert text only", () => {
  const t = docxXmlToText(docXml(para("&lt;script&gt;alert(1)&lt;/script&gt;") + `<w:p><w:hyperlink r:id="x"><w:r><w:t>link text</w:t></w:r></w:hyperlink></w:p>` + "<!DOCTYPE x [<!ENTITY e SYSTEM \"file:///etc/passwd\">]>" + para("&e; &#0; ok")));
  assert.match(t, /<script>alert\(1\)<\/script>/); // text, escaped later by the renderer
  assert.match(t, /link text/);
  assert.doesNotMatch(t, /root:/);
});

// ---- matching ------------------------------------------------------------------

const NOTES = [
  "12.12.26 Notes",
  "- Need to add option to cancel subscription",
  "- Budget numbers keep getting erased after refresh",
  "- Members can't export their statements as PDF",
  "- The “Connect” page shows old pricing – fix it",
  "- Sponsor level names should be editable",
].join("\n");

const mark = (sections: string[], wording: string) =>
  findHighlights(sections.map((text) => ({ text })), wording).map((r) => sections[r.section].slice(r.start, r.end));

test("match: exact normalized substring ignores case, quotes, dashes and spacing", () => {
  assert.deepEqual(mark([NOTES], '"NEED  to add option to cancel subscription"'), ["Need to add option to cancel subscription"]);
  assert.deepEqual(mark([NOTES], 'the "Connect" page shows old pricing - fix it'), ["The “Connect” page shows old pricing – fix it"]);
});

test("match: condensed wording joined by ' / ' or ';' highlights each bullet", () => {
  assert.deepEqual(mark([NOTES], "Budget numbers erased / export statements as PDF"), [
    "- Budget numbers keep getting erased after refresh",
    "- Members can't export their statements as PDF",
  ]);
  assert.deepEqual(mark([NOTES], "cancel subscription option; sponsor level names editable"), [
    "- Need to add option to cancel subscription",
    "- Sponsor level names should be editable",
  ]);
});

test("match: searches attachment sections too and returns the right section index", () => {
  const r = findHighlights([{ text: "Hi, notes attached." }, { text: NOTES }], "members export statements as PDF");
  assert.equal(r.length, 1);
  assert.equal(r[0].section, 1);
});

test("match: no confident match means no mark (never a wrong passage)", () => {
  assert.deepEqual(mark([NOTES], "Totally unrelated wording about invoices and refunds"), []);
  assert.deepEqual(mark([NOTES], "subscription"), []); // one token is not confident
  assert.deepEqual(mark([NOTES], ""), []);
  assert.deepEqual(mark([NOTES], null as any), []);
  assert.deepEqual(mark([""], "anything at all here"), []);
  // Two different lines tying exactly are ambiguous; identical lines (same note under two headings) are both genuine.
  assert.deepEqual(mark(["- fix the budget export now\n- fix the budget export soon"], "fix budget exports"), []);
  assert.deepEqual(mark(["- fix the budget export\n- fix the budget export"], "fix budget exports"), ["- fix the budget export", "- fix the budget export"]);
});

test("match: hostile wording cannot break or stall the matcher", () => {
  const nasty = ["(((", "[a-z]+*", "\\", "<script>", "a".repeat(100000), "/".repeat(5000), "; ".repeat(5000), "\u0000‮", "x y ".repeat(20000)];
  const t0 = Date.now();
  for (const w of nasty) assert.ok(Array.isArray(findHighlights([{ text: NOTES }, { text: "line\n".repeat(3000) }], w)));
  assert.ok(Date.now() - t0 < 5000);
});

// ---- Source text block ------------------------------------------------------------

test("Source text: labelled indented block only; flush-left ends it; blank lines inside are kept", () => {
  const d = [
    `Forge thread ${T}`,
    "Source text: 12.12.26 Notes.docx",
    "  - First bullet",
    "",
    "    - nested bullet",
    "  - Second bullet",
    "internal note, flush left",
    "  - not part of the block",
  ].join("\n");
  const r = parseSourceText(d)!;
  assert.equal(r.title, "12.12.26 Notes.docx");
  assert.equal(r.text, "- First bullet\n\n  - nested bullet\n- Second bullet");
  assert.equal(parseSourceText("no label here\n  - x"), null);
  assert.equal(parseSourceText("Source text:\nflush-left only"), null);
  assert.equal(parseSourceText(null), null);
});

// ---- build, render, scrubbing, authorization ---------------------------------------------

const ATT_TEXT = "- Call me on (503) 555-0142 about export\n- Write to ann@client.com\n123 Main Street\nPortland, OR 97201\n- Budget numbers keep getting erased";
function report(scrub: boolean, opts: { attText?: string | null; notes?: boolean; wording?: string } = {}) {
  return buildReport({
    projectName: "P", scrub, now: new Date("2026-12-16T12:00:00Z"),
    goals: [{ id: "g", name: "G", description: opts.notes ? `Forge thread: ${T}\nSource text: Typed notes\n  - Budget numbers keep getting erased\n  - Other bullet` : `Forge thread: ${T}` }],
    tasks: [{
      name: "#1 Budget", completed: false, goal_id: "g", parent_id: null, created_at: "2026-12-12T00:00:00Z", completed_at: null,
      description: `REQUEST #1 (R, 2026-12-12)\nClient wording: "${opts.wording ?? "Budget numbers erased"}"`,
    }],
    emailMessages: [{
      id: "m1", threadId: T, subject: "Re: Notes", body: "Here are my notes.", at: "2026-12-12T20:00:00Z", sender: "Ann",
      attachments: [
        { filename: "12.12.26 Notes.docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 10, text: opts.attText === undefined ? ATT_TEXT : opts.attText },
        { filename: "screenshot.png", contentType: "image/png", size: 5 },
      ],
    }],
  });
}

test("attachment text: shown below the body with its filename; images listed by name only", () => {
  const html = renderReportHtml(report(false));
  const modal = /<div class="modal"[\s\S]*?<div class="mbody">([\s\S]*?)<\/div><\/div><\/div>/.exec(html)![1];
  assert.match(modal, /<div class="msec">Here are my notes\.<\/div>/);
  assert.match(modal, /<h3 class="att">12\.12\.26 Notes\.docx<\/h3>/);
  assert.match(modal, /Also attached \(not shown\): screenshot\.png/);
  assert.doesNotMatch(modal, /<img|<video|<a href=[^>]*screenshot/);
  assert.ok(modal.indexOf("Here are my notes") < modal.indexOf("12.12.26 Notes.docx"));
});

test("highlight: the matching bullet is wrapped in <mark>, the opener targets it, a jump link exists", () => {
  const html = renderReportHtml(report(false));
  assert.match(html, /<mark id="mk-task-1">- Budget numbers keep getting erased<\/mark>/);
  assert.match(html, /<a href="#mk-task-1" aria-haspopup="dialog">What you asked<\/a>/);
  assert.match(html, /<a class="jmp" href="#mk-task-1" aria-label="Jump to the report's highlighted request\."/);
  assert.equal((html.match(/<mark /g) ?? []).length, 1);
});

test("highlight: no confident match means no mark and the opener targets the modal", () => {
  const html = renderReportHtml(report(false, { wording: "Totally unrelated words about invoices" }));
  assert.doesNotMatch(html, /<mark /);
  assert.doesNotMatch(html, /class="jump"/);
  assert.match(html, /<a href="#ask-task-1" aria-haspopup="dialog">/);
});

test("escaping: attachment text, filenames and notes titles are escaped; no script, no raw tags", () => {
  const r = buildReport({
    projectName: "P", scrub: false, now: new Date("2026-12-16T12:00:00Z"),
    goals: [{ id: "g", name: "G", description: `Forge thread: ${T}\nSource text: <img src=x onerror=1>\n  <script>alert(1)</script>` }],
    tasks: [{ name: "#1 T", completed: false, goal_id: "g", parent_id: null, description: `REQUEST #1 (R, 2026-12-12)\nClient wording: "script alert"` }],
    emailMessages: [{ id: "m", threadId: T, subject: "S", body: "b", at: "2026-12-12T20:00:00Z", sender: "A",
      attachments: [{ filename: "<b>x</b>.docx", contentType: null, size: 1, text: "<script>alert(1)</script> & <b>" }, { filename: "\"><svg onload=1>.png", contentType: "image/png", size: 1 }] }],
  });
  const html = renderReportHtml(r);
  assert.doesNotMatch(html, /<script>alert|<img src=x|<svg onload|<b>x|<b>"/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; &lt;b&gt;/);
  assert.match(html, /&lt;svg onload=1&gt;\.png/);
});

test("public mode scrubs attachment text, notes and filenames; other modes keep them", () => {
  const pub = renderReportHtml(report(true));
  assert.doesNotMatch(pub, /555-0142|ann@client\.com|123 Main|97201/);
  assert.match(pub, /\[phone hidden\]/);
  assert.match(pub, /\[email hidden\]/);
  const full = renderReportHtml(report(false));
  assert.match(full, /\(503\) 555-0142/);
  assert.match(full, /ann@client\.com/);
  assert.match(full, /123 Main Street/);
  assert.equal(scrubPlainText("mail a@b.co 5035550142", true), "mail [email hidden] [phone hidden]");
  assert.equal(scrubPlainText("mail a@b.co", false), "mail a@b.co");
  // typed notes (Source text) follow the same rule
  const n = buildReport({
    projectName: "P", scrub: true, now: new Date(),
    goals: [{ id: "g", name: "G", description: `Forge thread: ${T}\nSource text:\n  Call 503-555-0142` }],
    tasks: [{ name: "#1 T", completed: false, goal_id: "g", parent_id: null, description: "REQUEST #1 (R, 2026-12-12)\nClient wording: \"x y z\"" }],
    emailMessages: [{ id: "m", threadId: T, subject: "S", body: "b", at: "2026-12-12T20:00:00Z", sender: "A" }],
  });
  assert.equal(n.emails[0].sections[1].text, "Call [phone hidden]");
});

test("Source text block becomes attached notes only when the message has no extracted attachment text", () => {
  const r = report(false, { attText: null, notes: true });
  assert.deepEqual(r.emails[0].sections.map((s) => [s.kind, s.heading]), [["body", null], ["notes", "Typed notes"]]);
  assert.deepEqual(r.emails[0].listedAttachments, ["12.12.26 Notes.docx", "screenshot.png"]);
  const withText = report(false, { notes: true });
  assert.deepEqual(withText.emails[0].sections.map((s) => s.kind), ["body", "attachment"]);
});

test("metadata whitelist: only filename, type, size and extracted text leave metadata_json", () => {
  const out = attachmentsFromMetadata({
    attachments: [
      { filename: "a.docx", contentType: "x", size: 5, cid: "secret-cid", url: "/api/email/messages/m/attachments/0", from: "me@x.com", extracted_text: "hello", attachmentIndex: 0 },
      { filename: "inline.png", related: true },
      { filename: "inl.png", contentDisposition: "inline", cid: "c" },
    ],
    from: "someone@x.com", to: ["a@b.com"],
  });
  assert.deepEqual(out, [{ filename: "a.docx", contentType: "x", size: 5, text: "hello" }]);
  assert.deepEqual(attachmentsFromMetadata(null), []);
  assert.deepEqual(attachmentsFromMetadata({ attachments: "nope" }), []);
});

test("authorization parity: attachment text is only reachable through an authorized thread", async () => {
  const P = "p1";
  const rows: Record<string, any[]> = {
    projects: [{ id: P, name: "Proj", organization_id: "O1", deleted_at: null, project_organizations: [] }],
    goals: [],
    tasks: [{ project_id: P, name: "#1 T", completed: false, goal_id: null, parent_id: null, deleted_at: null, description: `REQUEST #1 (R, 2026-12-12)\nClient wording: "budget erased numbers"\nSource email: x (Forge thread ${T})` }],
    email_threads: [{ id: T, project_id: P, mailbox_id: "mb", created_at: "2026-12-01" }],
    email_thread_projects: [], mailboxes: [{ id: "mb", organization_id: "O1" }],
    email_messages: [{ id: "m1", thread_id: T, direction: "inbound", subject: "S", body_text: "b", body_html: null, sent_at: "2026-12-12T10:00:00Z", received_at: null, created_at: "2026-12-12T10:00:00Z",
      attachments: [{ filename: "n.docx", size: 1, extracted_text: "budget numbers erased secret attachment text", from: "x@y.com" }] }],
    email_participants: [],
  };
  const db = {
    from(t: string) {
      const f: Array<(r: any) => boolean> = [];
      const q: any = {
        select() { return q; }, eq(c: string, v: unknown) { f.push((r) => r[c] === v); return q; },
        in(c: string, v: unknown[]) { f.push((r) => v.includes(r[c])); return q; }, is(c: string, v: unknown) { f.push((r) => (r[c] ?? null) === v); return q; },
        order() { return q; }, limit() { return q; },
        maybeSingle: async () => ({ data: (rows[t] ?? []).find((r) => f.every((x) => x(r))) ?? null, error: null }),
        then(res: any, rej: any) { return Promise.resolve({ data: (rows[t] ?? []).filter((r) => f.every((x) => x(r))), error: null }).then(res, rej); },
      };
      return q;
    },
  };
  const ok = await loadClientReport(db, P, { createdBy: "u1", canReadThread: async () => true, scrub: false });
  assert.match(renderReportHtml(ok!), /secret attachment text/);
  assert.match(renderReportHtml(ok!), /<mark id="mk-task-1">/);
  for (const denied of [async () => false, async () => { throw new Error("x"); }]) {
    const r = await loadClientReport(db, P, { createdBy: "u1", canReadThread: denied, scrub: false });
    assert.doesNotMatch(renderReportHtml(r!), /secret attachment text|n\.docx/);
  }
  const noCreator = await loadClientReport(db, P, { createdBy: null, canReadThread: async () => true, scrub: false });
  assert.doesNotMatch(renderReportHtml(noCreator!), /secret attachment text/);
});

test("two goals sharing one thread: each email shows only its own goal's Source text, never the other's", () => {
  const r = buildReport({
    projectName: "P", scrub: false, now: new Date("2026-12-20T12:00:00Z"),
    goals: [
      { id: "g1", name: "First batch", description: `Forge thread: ${T}\nSource text: First notes.docx\n  Shelving\n  - Labels fade after a month\n  - Add a bigger font for the sign by the door` },
      { id: "g2", name: "Second batch", description: `Forge thread: ${T}\nSource text: Second notes.docx\n  Desk\n  - The stamp counter resets itself overnight\n  - Show the closing time in the footer` },
    ],
    tasks: [
      { name: "#1 Labels", completed: false, goal_id: "g1", parent_id: null, created_at: "2026-12-12T00:00:00Z", completed_at: null, description: `REQUEST #1 (R, 2026-12-12)\nClient wording: "Labels fade after a month"` },
      { name: "#2 Stamp", completed: false, goal_id: "g2", parent_id: null, created_at: "2026-12-14T00:00:00Z", completed_at: null, description: `REQUEST #2 (R, 2026-12-14)\nClient wording: "The stamp counter resets itself overnight"` },
    ],
    emailMessages: [
      { id: "m1", threadId: T, subject: "Notes", body: "First email", at: "2026-12-12T20:00:00Z", sender: "Ann" },
      { id: "m2", threadId: T, subject: "Re: Notes", body: "Second email", at: "2026-12-14T20:00:00Z", sender: "Ann" },
      { id: "m3", threadId: T, subject: "Re: Re: Notes", body: "Unrelated third", at: "2026-12-13T20:00:00Z", sender: "Ann" },
    ],
  });
  const t1 = r.groups[0].tasks[0], t2 = r.groups[1].tasks[0];
  const e1 = r.emails.find((e) => e.anchor === t1.emailAnchor)!;
  const e2 = r.emails.find((e) => e.anchor === t2.emailAnchor)!;
  assert.notEqual(e1.anchor, e2.anchor);
  assert.deepEqual(e1.sections.filter((s) => s.kind === "notes").map((s) => s.heading), ["First notes.docx"]);
  assert.deepEqual(e2.sections.filter((s) => s.kind === "notes").map((s) => s.heading), ["Second notes.docx"]);
  assert.doesNotMatch(JSON.stringify(e2.sections), /Labels fade/);
  assert.doesNotMatch(JSON.stringify(e1.sections), /stamp counter/);
  // each request is highlighted in its own email
  const html = renderReportHtml(r);
  assert.match(html, /id="mk-task-1"/);
  assert.match(html, /id="mk-task-2"/);
});

test("a goal's Source text never lands on another thread's email, even when its task points there", () => {
  const B = "22222222-2222-4222-8222-222222222222";
  const r = buildReport({
    projectName: "P", scrub: false, now: new Date("2026-12-20T12:00:00Z"),
    goals: [{ id: "g1", name: "Batch", description: `Forge thread: ${T}\nSource text: Goal notes.docx\n  - Labels fade after a month` }],
    tasks: [{ name: "#1 Other thread", completed: false, goal_id: "g1", parent_id: null, created_at: "2026-12-12T00:00:00Z", completed_at: null,
      description: `REQUEST #1 (R, 2026-12-12)\nForge thread: ${B}\nClient wording: "Labels fade after a month"` }],
    emailMessages: [
      { id: "ma", threadId: T, subject: "A", body: "On the goal's thread", at: "2026-12-12T20:00:00Z", sender: "Ann" },
      { id: "mb", threadId: B, subject: "B", body: "On the task's own thread", at: "2026-12-12T21:00:00Z", sender: "Ann" },
    ],
  });
  const e = r.emails.find((x) => x.anchor === r.groups[0].tasks[0].emailAnchor)!;
  assert.equal(e.subject, "B");
  assert.deepEqual(e.sections.map((s) => s.kind), ["body"]);
});
