import assert from "node:assert/strict";
import test from "node:test";

import { buildFromAddress, DEFAULT_FROM_EMAIL } from "../email-from";

const DEFAULT = `"Focus: Forge" <${DEFAULT_FROM_EMAIL}>`;

test("wraps a bare address with a quoted display name", () => {
  assert.equal(
    buildFromAddress("noreply@focusforge.dev", "Focus: Forge"),
    '"Focus: Forge" <noreply@focusforge.dev>',
  );
});

test("quotes a name containing a comma", () => {
  assert.equal(
    buildFromAddress("a@b.co", "Forge, Inc"),
    '"Forge, Inc" <a@b.co>',
  );
});

test("escapes quotes and backslashes in the name", () => {
  assert.equal(
    buildFromAddress("a@b.co", 'Fo"r\\ge'),
    '"Fo\\"r\\\\ge" <a@b.co>',
  );
});

test("uses a full mailbox value verbatim instead of double-wrapping", () => {
  assert.equal(
    buildFromAddress("Focus Forge <noreply@focusforge.dev>", "Focus: Forge"),
    "Focus Forge <noreply@focusforge.dev>",
  );
});

test("trims whitespace", () => {
  assert.equal(
    buildFromAddress("  noreply@focusforge.dev ", "Focus: Forge"),
    '"Focus: Forge" <noreply@focusforge.dev>',
  );
});

test("falls back to the default for empty and whitespace-only values", () => {
  assert.equal(buildFromAddress("", "Focus: Forge"), DEFAULT);
  assert.equal(buildFromAddress("   ", "Focus: Forge"), DEFAULT);
});

test("falls back to the default for malformed values", () => {
  for (const bad of ["Forge <a@b.c> junk", "a@b.c>", "not-an-address", "<>", "a@b@c.d"]) {
    assert.equal(buildFromAddress(bad, "Focus: Forge"), DEFAULT, bad);
  }
});
