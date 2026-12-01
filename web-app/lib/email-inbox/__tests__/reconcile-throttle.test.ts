import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  MAILBOX_RECONCILE_THROTTLE_MS,
  shouldRunMailboxReconcile,
} from "../reconcile-throttle";

const NOW = 1_700_000_000_000;

describe("shouldRunMailboxReconcile", () => {
  test("runs a first-ever no-op so Sent/read-state catch up after boot", () => {
    assert.equal(
      shouldRunMailboxReconcile({
        isNoOp: true,
        lastReconcileAt: undefined,
        now: NOW,
      }),
      true,
    );
  });

  test("skips a no-op that is still inside the 10-minute window", () => {
    assert.equal(
      shouldRunMailboxReconcile({
        isNoOp: true,
        lastReconcileAt: NOW - 60_000,
        now: NOW,
      }),
      false,
    );
  });

  test("allows a no-op once the 10-minute window has elapsed", () => {
    assert.equal(
      shouldRunMailboxReconcile({
        isNoOp: true,
        lastReconcileAt: NOW - MAILBOX_RECONCILE_THROTTLE_MS,
        now: NOW,
      }),
      true,
    );
  });

  test("throttles a non-no-op sync inside the window", () => {
    assert.equal(
      shouldRunMailboxReconcile({
        isNoOp: false,
        lastReconcileAt: NOW - 60_000,
        now: NOW,
      }),
      false,
    );
  });

  test("runs a non-no-op sync after the window elapses", () => {
    assert.equal(
      shouldRunMailboxReconcile({
        isNoOp: false,
        lastReconcileAt: NOW - MAILBOX_RECONCILE_THROTTLE_MS - 1,
        now: NOW,
      }),
      true,
    );
  });
});
