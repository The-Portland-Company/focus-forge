import assert from "node:assert/strict";
import test from "node:test";

import { buildFromAddress } from "../email-from";

test("wraps a bare address with the display name", () => {
  assert.equal(
    buildFromAddress("noreply@focusforge.dev", "Focus: Forge"),
    "Focus: Forge <noreply@focusforge.dev>",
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
    "Focus: Forge <noreply@focusforge.dev>",
  );
});
