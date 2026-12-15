/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import {
  generateReportToken,
  hashReportToken,
  isWellFormedReportToken,
  resolveReportLink,
} from "../client-report/token";

function fakeAdmin(rows: Array<Record<string, any>>, log: any[] = [], failWith?: string) {
  return {
    from(table: string) {
      assert.equal(table, "project_report_links");
      return {
        select(cols: string) {
          log.push({ cols });
          return {
            eq(col: string, val: string) {
              log.push({ col, val });
              return {
                maybeSingle: async () => {
                  if (failWith) return { data: null, error: { message: failWith } };
                  return { data: rows.find((r) => r[col] === val) ?? null, error: null };
                },
              };
            },
          };
        },
      };
    },
  };
}

test("tokens are 32 random bytes, url-safe, unique", () => {
  const a = generateReportToken();
  const b = generateReportToken();
  assert.notEqual(a, b);
  assert.equal(Buffer.from(a, "base64url").length, 32);
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(isWellFormedReportToken(a));
});

test("hash is lowercase hex sha256 and never equals the token", () => {
  const t = generateReportToken();
  const h = hashReportToken(t);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.notEqual(h, t);
  assert.equal(h, hashReportToken(t));
  assert.equal(hashReportToken("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("well-formedness rejects junk", () => {
  for (const bad of ["", "short", "a".repeat(44), `${"a".repeat(42)}!`, undefined, null, 5]) {
    assert.equal(isWellFormedReportToken(bad), false);
  }
});

const NOW = new Date("2026-12-15T00:00:00Z");

test("valid, unexpired, unrevoked token resolves; explicit columns only; looked up by hash", async () => {
  const token = generateReportToken();
  const log: any[] = [];
  const admin = fakeAdmin(
    [{ id: "l1", project_id: "p1", token_hash: hashReportToken(token), expires_at: "2027-01-01T00:00:00Z", revoked_at: null }],
    log,
  );
  const row = await resolveReportLink(admin, token, NOW);
  assert.deepEqual(row, {
    id: "l1", project_id: "p1", expires_at: "2027-01-01T00:00:00Z", revoked_at: null, created_by: null,
    access_mode: "members", allowed_emails: [], passcode_hash: null, passcode_version: 0, passcode_failures: 0, passcode_locked_until: null,
  });
  assert.equal(
    log[0].cols,
    "id,project_id,expires_at,revoked_at,created_by,access_mode,allowed_emails,passcode_hash,passcode_version,passcode_failures,passcode_locked_until",
  );
  assert.equal(log[1].col, "token_hash");
  assert.equal(log[1].val, hashReportToken(token));
  assert.notEqual(log[1].val, token); // raw token never sent to the database
});

test("unknown, expired, revoked and malformed all resolve to the same null", async () => {
  const token = generateReportToken();
  const hash = hashReportToken(token);
  const base = { id: "l1", project_id: "p1", token_hash: hash };
  const results = await Promise.all([
    resolveReportLink(fakeAdmin([]), token, NOW), // unknown
    resolveReportLink(fakeAdmin([{ ...base, expires_at: "2026-12-14T00:00:00Z", revoked_at: null }]), token, NOW), // expired
    resolveReportLink(fakeAdmin([{ ...base, expires_at: null, revoked_at: "2026-12-01T00:00:00Z" }]), token, NOW), // revoked
    resolveReportLink(fakeAdmin([{ ...base, expires_at: "not-a-date", revoked_at: null }]), token, NOW), // bad expiry fails closed
    resolveReportLink(fakeAdmin([]), "short", NOW), // malformed
    resolveReportLink(fakeAdmin([]), undefined, NOW),
  ]);
  for (const r of results) assert.equal(r, null);
});

test("malformed input still performs the same single hash lookup (no early-exit branch)", async () => {
  const log: any[] = [];
  await resolveReportLink(fakeAdmin([], log), "x", NOW);
  assert.equal(log.filter((l) => l.col === "token_hash").length, 1);
});

test("a database failure throws rather than looking like a valid or invalid token", async () => {
  await assert.rejects(resolveReportLink(fakeAdmin([], [], "boom"), generateReportToken(), NOW));
});
