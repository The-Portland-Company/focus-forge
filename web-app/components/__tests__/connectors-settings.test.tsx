/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectorsSettings } from "../connectors-settings";
import { SssBalancePanel } from "../sss-balance-panel";
import { DevnotesInstallBanner } from "../devnotes-install-banner";
import { CONNECTOR_CATALOG, DEVNOTES_SALES_URL } from "../../lib/connectors/catalog";
import { describeBalance } from "../../lib/media-storage/balance";

const TOP = "https://ac.test/storage";

test("catalog lists exactly Snap, Shoot, Share and DevNotes", () => {
  assert.deepEqual(CONNECTOR_CATALOG.map((c) => c.name), ["Snap, Shoot, Share", "DevNotes"]);
});

test("connectors tab renders both entries and the DevNotes install CTA", () => {
  const html = renderToStaticMarkup(
    <ConnectorsSettings organizations={[{ id: "o1", name: "Acme", canManage: true }]} />,
  );
  assert.match(html, /Snap, Shoot, Share/);
  assert.match(html, /DevNotes/);
  assert.match(html, /data-testid="devnotes-install-banner"/);
  assert.ok(html.includes(`href="${DEVNOTES_SALES_URL}"`));
});

test("connectors tab with no organizations says so for SSS", () => {
  const html = renderToStaticMarkup(<ConnectorsSettings organizations={[]} />);
  assert.match(html, /Create an organization to register storage/);
});

test("install banner links to the sales page", () => {
  const html = renderToStaticMarkup(<DevnotesInstallBanner />);
  assert.match(html, /https:\/\/focusforge\.dev\/#devnotes/);
  assert.match(html, /Install DevNotes/);
});

test("balance panel: unregistered has no top-up link and says register + prepay", () => {
  const html = renderToStaticMarkup(
    <SssBalancePanel balance={describeBalance({ configured: false, balanceCredits: null })} topUpUrl={TOP} />,
  );
  assert.match(html, /data-state="unregistered"/);
  assert.match(html, /Register this organization and prepay/);
  assert.ok(!html.includes(TOP));
});

test("balance panel: zero balance warns and offers prepay link", () => {
  const html = renderToStaticMarkup(
    <SssBalancePanel balance={describeBalance({ configured: true, balanceCredits: 0 })} topUpUrl={TOP} />,
  );
  assert.match(html, /data-state="zero"/);
  assert.match(html, /Prepay balance in Account Center/);
  assert.ok(html.includes(`href="${TOP}"`));
});

test("balance panel: funded shows credits and top-up link", () => {
  const html = renderToStaticMarkup(
    <SssBalancePanel balance={describeBalance({ configured: true, balanceCredits: 250, balanceDollars: 2.5 })} topUpUrl={TOP} />,
  );
  assert.match(html, /data-state="funded"/);
  assert.match(html, /250 credits \(\$2\.50\)/);
  assert.match(html, /Top up balance in Account Center/);
});
