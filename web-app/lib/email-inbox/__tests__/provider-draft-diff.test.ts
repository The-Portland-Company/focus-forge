import assert from "node:assert/strict";
import test from "node:test";

import {
  jsonValuesEqual,
  providerDraftChanged,
} from "../provider-draft-diff";

const base = {
  status: "draft",
  subject: "Hello",
  content_text: "body",
  content_html: null,
  to_json: [{ email: "a@b.com", name: null }],
  cc_json: [],
  bcc_json: [],
  internet_message_id: "<x@y>",
  provider_folder_path: "[Gmail]/Drafts",
};

test("identical row is unchanged, even with jsonb key reordering", () => {
  const stored = { ...base, to_json: [{ name: null, email: "a@b.com" }] };
  assert.equal(providerDraftChanged(stored, base), false);
});

test("a differing column is reported as changed", () => {
  assert.equal(providerDraftChanged({ ...base, subject: "Old" }, base), true);
  assert.equal(
    providerDraftChanged({ ...base, to_json: [{ email: "z@b.com", name: null }] }, base),
    true,
  );
  assert.equal(providerDraftChanged({ ...base, status: "sent" }, base), true);
});

test("missing existing row or column counts as changed", () => {
  assert.equal(providerDraftChanged(null, base), true);
  const { subject: _omit, ...partial } = base;
  assert.equal(providerDraftChanged(partial, base), true);
});

test("jsonValuesEqual basics", () => {
  assert.equal(jsonValuesEqual([1, 2], [2, 1]), false);
  assert.equal(jsonValuesEqual({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
  assert.equal(jsonValuesEqual(null, undefined), true);
  assert.equal(jsonValuesEqual("", null), false);
});
