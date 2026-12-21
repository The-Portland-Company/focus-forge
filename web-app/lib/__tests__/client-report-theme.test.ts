/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import { handleReportGet, type ReportDeps } from "../client-report/handlers";
import { generateReportToken, hashReportToken } from "../client-report/token";
import { renderReportHtml, reportThemeFromPreset, REPORT_CSS, REPORT_CSS_HASH } from "../client-report/render";
import { REPORT_HEADERS } from "../client-report/headers";
import type { ClientReport } from "../client-report/build";
import { createHash } from "crypto";

const NOW = new Date("2026-12-16T12:00:00Z");

function block(css: string, open: string): string {
  const i = css.indexOf(open);
  assert.ok(i >= 0, `missing ${open}`);
  let depth = 0;
  for (let j = css.indexOf("{", i); j < css.length; j++) {
    if (css[j] === "{") depth++;
    else if (css[j] === "}" && --depth === 0) return css.slice(i, j + 1);
  }
  throw new Error("unbalanced");
}

const emptyReport = { projectName: "Proj", generatedAt: NOW.toISOString(), total: 0, done: 0, groups: [], emails: [], needsAnswer: [], approvals: {} } as unknown as ClientReport;

test("light tokens live under prefers-color-scheme: light, dark tokens under dark and as the fallback", () => {
  assert.match(block(REPORT_CSS, "@media (prefers-color-scheme:light)"), /:root\{color-scheme:light;--background:#fafafa/);
  assert.match(block(REPORT_CSS, "@media (prefers-color-scheme:dark)"), /:root\{color-scheme:dark;--background:#09090b/);
  assert.match(REPORT_CSS, /^\s*:root\{--radius:\.5rem;color-scheme:dark;--background:#09090b/m);
});

test("data-theme overrides come after the media queries and win on specificity", () => {
  const i = REPORT_CSS.indexOf("html[data-theme=light]{color-scheme:light");
  const j = REPORT_CSS.indexOf("html[data-theme=dark]{color-scheme:dark");
  assert.ok(i > REPORT_CSS.indexOf("@media (prefers-color-scheme:light)"));
  assert.ok(j > REPORT_CSS.indexOf("@media (prefers-color-scheme:dark)"));
});

test("print stays light even when a dark theme is pinned", () => {
  const p = block(REPORT_CSS, "@media print");
  assert.match(p, /:root,html\[data-theme\]\{color-scheme:light;[^}]*--background:#fff\}/);
});

test("no hardcoded status/shadow colours remain outside the token sets", () => {
  const body = REPORT_CSS.slice(REPORT_CSS.indexOf("*{box-sizing"));
  assert.doesNotMatch(body, /\.pill\.s-[a-z_]+\{[^}]*#[0-9a-f]{3,6}/i);
  assert.doesNotMatch(body, /box-shadow:[^;}]*rgba\(0,0,0/);
});

test("reportThemeFromPreset maps Forge theme_preset values; system/unknown/null follow the OS", () => {
  for (const v of ["light", "neutral-light", "liquid-glass-light"]) assert.equal(reportThemeFromPreset(v), "light");
  for (const v of ["dark", "neutral-dark", "liquid-glass-dark"]) assert.equal(reportThemeFromPreset(v), "dark");
  for (const v of ["system", "liquid-glass", "bogus", "", null, undefined]) assert.equal(reportThemeFromPreset(v), null);
});

test("render emits data-theme only when a theme is pinned; still zero-JS with a valid CSP hash", () => {
  assert.match(renderReportHtml(emptyReport, { theme: "light" }), /<html lang="en" data-theme="light">/);
  assert.match(renderReportHtml(emptyReport, { theme: "dark" }), /<html lang="en" data-theme="dark">/);
  assert.match(renderReportHtml(emptyReport), /<html lang="en"><head>/);
  for (const theme of [undefined, "light", "dark"] as const) {
    const html = renderReportHtml(emptyReport, { theme });
    assert.doesNotMatch(html, /<script|\son[a-z]+=/i);
  }
  assert.equal(REPORT_CSS_HASH, `sha256-${createHash("sha256").update(REPORT_CSS, "utf8").digest("base64")}`);
  assert.ok(REPORT_HEADERS["Content-Security-Policy"].includes(`style-src '${REPORT_CSS_HASH}'`));
  assert.match(REPORT_HEADERS["Content-Security-Policy"], /script-src 'none'/);
});

// ---- handler: the viewer's profile preference reaches <html> -------------------

function admin(profileRows: Array<Record<string, unknown>>, token: string) {
  const tables: Record<string, Array<Record<string, any>>> = {
    project_report_links: [{ id: "l1", project_id: "p1", token_hash: hashReportToken(token), expires_at: null, revoked_at: null, created_by: null, access_mode: "public", allowed_emails: [] }],
    projects: [{ id: "p1", name: "Proj", deleted_at: null }],
    goals: [], tasks: [], profiles: profileRows as any,
  };
  return {
    from(table: string) {
      const f: Array<(r: any) => boolean> = [];
      const q: any = {
        select() { return q; }, update() { return q; }, order() { return q; }, limit() { return q; },
        eq(c: string, v: unknown) { f.push((r) => r[c] === v); return q; },
        in(c: string, v: unknown[]) { f.push((r) => v.includes(r[c])); return q; },
        is(c: string, v: unknown) { f.push((r) => (r[c] ?? null) === v); return q; },
        maybeSingle: async () => ({ data: (tables[table] ?? []).find((r) => f.every((x) => x(r))) ?? null, error: null }),
        then(res: any, rej: any) { return Promise.resolve({ data: (tables[table] ?? []).filter((r) => f.every((x) => x(r))), error: null }).then(res, rej); },
      };
      return q;
    },
  };
}

async function page(viewer: ReportDeps["viewer"], profiles: Array<Record<string, unknown>>): Promise<string> {
  const token = generateReportToken();
  const deps: ReportDeps = { admin: admin(profiles, token), viewer, isMember: async () => true, canReadThread: async () => false, allow: () => true, clientIp: "1.1.1.1", now: NOW };
  const res = await handleReportGet(new Request(`https://forge.example.com/report/${token}`), token, deps);
  assert.equal(res.status, 200);
  return res.text();
}

test("handler: a viewer pinned to light/dark gets data-theme; system, unknown profile and anonymous do not", async () => {
  const v = async () => ({ userId: "u1", verifiedEmail: "a@x.com" });
  assert.match(await page(v, [{ id: "u1", theme_preset: "neutral-light" }]), /<html lang="en" data-theme="light">/);
  assert.match(await page(v, [{ id: "u1", theme_preset: "dark" }]), /<html lang="en" data-theme="dark">/);
  assert.match(await page(v, [{ id: "u1", theme_preset: "system" }]), /<html lang="en"><head>/);
  assert.match(await page(v, []), /<html lang="en"><head>/);
  assert.match(await page(async () => null, [{ id: "u1", theme_preset: "light" }]), /<html lang="en"><head>/);
  assert.match(await page(async () => { throw new Error("boom"); }, []), /<html lang="en"><head>/);
});

test("approval button carries a CSS-only spinner shown on press/focus, static under reduced motion", () => {
  assert.match(REPORT_CSS, /\.appr \.spin\{display:none;[^}]*animation:appr-spin/);
  assert.match(REPORT_CSS, /\.appr button:active \.spin,\.appr button:focus:not\(:focus-visible\) \.spin\{display:inline-block\}/);
  assert.match(REPORT_CSS, /@keyframes appr-spin/);
  assert.match(REPORT_CSS, /prefers-reduced-motion:reduce\)\{\.appr \.spin\{animation:none/);
  const html = renderReportHtml(
    { ...emptyReport, groups: [], needsAnswer: [] } as unknown as ClientReport,
    { approve: { token: "t", csrf: "c" } },
  );
  assert.doesNotMatch(html, /<script|\son[a-z]+=/i);
});
