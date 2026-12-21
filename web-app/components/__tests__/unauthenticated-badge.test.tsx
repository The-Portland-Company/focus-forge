/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UnauthenticatedBadge } from "../unauthenticated-badge";
import { encodeDevnotesMeta } from "../../lib/devnotes-unauth";

test("badge renders the label for a flagged task (camel and snake case)", () => {
  const meta = encodeDevnotesMeta({ unauthenticated: true });
  for (const task of [{ devnotesMeta: meta }, { devnotes_meta: meta }]) {
    const html = renderToStaticMarkup(<UnauthenticatedBadge task={task} />);
    assert.match(html, /User Reported — Unauthenticated/);
    assert.match(html, /data-testid="unauthenticated-badge"/);
    assert.match(html, /<svg/);
  }
});

test("badge renders nothing for authenticated, cleared, or missing meta", () => {
  const cases = [
    { devnotesMeta: encodeDevnotesMeta({ creator_email: "a@b.co" }) },
    { devnotesMeta: encodeDevnotesMeta({ unauthenticated_cleared_by: "u" }) },
    { devnotesMeta: null },
    {},
    null,
    undefined,
  ];
  for (const task of cases) {
    assert.equal(renderToStaticMarkup(<UnauthenticatedBadge task={task} />), "");
  }
});
