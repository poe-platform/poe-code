import assert from "node:assert/strict";
import test from "node:test";
import { AwkRetention } from "./awk-retention.js";

const gib = 2 ** 30;

for (const operation of ["admit", "replace"] as const) {
  for (const capacity of [gib, 2 * gib - 1, 2 * gib, 2 * gib + 1, Infinity]) {
    test(`${operation} keeps exact charges across the signed boundary with capacity ${capacity}`, () => {
      const retention = new AwkRetention(capacity);
      let creations = 0;
      const create = () => ++creations;
      const check = (expected: number) => {
        assert.equal(retention.retainedBytes, expected);
        assert.ok(retention.retainedBytes >= 0 && retention.retainedBytes <= capacity);
      };
      retention[operation](0, gib, create);
      check(gib);
      if (capacity < 2 * gib) {
        assert.throws(() => retention[operation](0, gib, create), /retained text limit exceeded/);
        check(gib);
        assert.equal(creations, operation === "replace" ? 1 : 0);
      } else {
        retention[operation](0, gib, create);
        check(2 * gib);
        retention[operation](gib, gib - 1, create);
        check(2 * gib - 1);
        retention[operation](gib - 1, gib, create);
        check(2 * gib);
        retention.release(gib);
        check(gib);
      }
      retention[operation](gib, 1, create);
      check(1);
      retention.release(1);
      check(0);
    });
  }

  test(`${operation} preserves accounting at the safe integer boundary`, () => {
    for (const capacity of [Number.MAX_SAFE_INTEGER, Infinity]) {
      const retention = new AwkRetention(capacity);
      retention[operation](0, Number.MAX_SAFE_INTEGER, () => undefined);
      assert.equal(retention.retainedBytes, Number.MAX_SAFE_INTEGER);
      let created = false;
      assert.throws(() => retention[operation](0, 1, () => { created = true; }));
      assert.equal(created, false);
      assert.equal(retention.retainedBytes, Number.MAX_SAFE_INTEGER);
      retention[operation](Number.MAX_SAFE_INTEGER - 1, 2, () => undefined);
      assert.equal(retention.retainedBytes, 3);
      retention.release(3);
      assert.equal(retention.retainedBytes, 0);
    }
  });

  test(`${operation} rejects invalid accounting without changing ownership`, () => {
    const retention = new AwkRetention(10);
    retention.admit(0, 5);
    for (const [previous, next] of [[-1, 1], [6, 1], [0.5, 1], [NaN, 1], [Infinity, 1],
      [0, -1], [0, 0.5], [0, NaN], [0, Infinity], [0, Number.MAX_SAFE_INTEGER + 1]] as const) {
      assert.throws(() => retention[operation](previous, next, () => assert.fail("created invalid replacement")), /invalid retained text accounting/);
      assert.equal(retention.retainedBytes, 5);
    }
    assert.throws(() => retention[operation](1, 7, () => assert.fail("created over-limit replacement")), /retained text limit exceeded/);
    assert.equal(retention.retainedBytes, 5);
  });

  test(`${operation} preserves charges when aborted and still allows release`, () => {
    const controller = new AbortController();
    const retention = new AwkRetention(Infinity, controller.signal);
    retention.admit(0, gib);
    const reason = new Error("cancelled");
    controller.abort(reason);
    assert.throws(() => retention[operation](gib, 1, () => assert.fail("created aborted replacement")), (error) => error === reason);
    assert.equal(retention.retainedBytes, gib);
    retention.release(gib);
    assert.equal(retention.retainedBytes, 0);
  });
}

test("replacement creation failure preserves the previous charge", () => {
  const retention = new AwkRetention(Infinity);
  retention.admit(0, 2 * gib);
  const reason = new Error("creation failed");
  assert.throws(() => retention.replace(gib, 1, () => { throw reason; }), (error) => error === reason);
  assert.equal(retention.retainedBytes, 2 * gib);
});

test("invalid releases preserve the previous charge", () => {
  const retention = new AwkRetention(Infinity);
  retention.admit(0, gib);
  for (const bytes of [-1, 0.5, NaN, Infinity, gib + 1]) {
    assert.throws(() => retention.release(bytes), /invalid retained text release/);
    assert.equal(retention.retainedBytes, gib);
  }
});

test("capacity must be a nonnegative safe integer or Infinity", () => {
  for (const capacity of [-1, 0.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => new AwkRetention(capacity), /retained text capacity/);
  }
  const retention = new AwkRetention(0);
  retention.admit(0, 0);
  assert.throws(() => retention.admit(0, 1), /retained text limit exceeded/);
  assert.equal(retention.retainedBytes, 0);
});
