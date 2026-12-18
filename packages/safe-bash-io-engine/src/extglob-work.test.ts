import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { compilePattern, compilePatternBoundaries } from "./shell/pattern.js";
import type { StringWork } from "./shell/string-operations.js";

function observeRows(t: TestContext) {
  let reads = 0;
  t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
    construct(target, args: [number]) {
      return new Proxy(new target(...args), {
        get(row, key) {
          if (typeof key === "string" && Number.isInteger(Number(key))) reads++;
          const value = Reflect.get(row, key, row);
          return typeof value === "function" ? value.bind(row) : value;
        },
      });
    },
  }));
  return { get reads() { return reads; } };
}

function workFor(signal = new AbortController().signal): StringWork {
  return { remaining: Infinity, steps: 0, signal, exhausted() { throw new Error("work exhausted"); } };
}

for (const pattern of ["+(a)", "+(a|aa)", "+(@(a|aa))", "!(a|aa)", "?(a)*"]) {
  test(`${pattern} charges row visits and yields within the work quantum`, async t => {
    const observed = observeRows(t);
    for (const length of [16, 32, 64, 128]) {
      const work = workFor();
      const match = await compilePattern(pattern, work, false, true);
      work.remaining = 1_000_000;
      work.steps = 0;
      const start = observed.reads;
      let previous = start;
      let checkpoints = 0;
      registerYieldCheckpoint(work.signal, () => {
        assert.ok(observed.reads - previous <= 128, "row scans must yield within 128 visits");
        previous = observed.reads;
        checkpoints++;
      });
      assert.equal(await match("a".repeat(length)), true);
      const reads = observed.reads - start;
      assert.ok(reads <= 1_000_000 - work.remaining + 1, `${reads} row reads exceed charged work`);
      assert.ok(observed.reads - previous <= 128);
      assert.ok(checkpoints > 0, "evaluation must reach the scheduler");
    }
  });
}

test("a finite budget stops extglob closure scans before the remaining row visits", async t => {
  const work = workFor();
  const match = await compilePattern("+(a)", work, false, true);
  const observed = observeRows(t);
  work.remaining = 400;
  work.steps = 0;
  await assert.rejects(async () => match("a".repeat(128)), { message: "work exhausted" });
  assert.ok(observed.reads <= 400);
});

for (const pattern of ["+(a|aa)", "+(@(a|aa))", "!(a|aa)"]) {
  test(`${pattern} charges memoized rows across boundary starts`, async t => {
    const work = workFor();
    const boundaries = await compilePatternBoundaries(pattern, work, false, true);
    const observed = observeRows(t);
    for (const [shortest, suffix] of [[false, false], [true, false], [false, true]]) {
      work.remaining = 1_000_000;
      const start = observed.reads;
      const length = 16;
      const result = await boundaries("a".repeat(length), shortest, suffix);
      const expected = Array.from({ length: length + 1 }, (_, position) => {
        if (pattern.startsWith("!")) return suffix ? (position === length - 1 || position === length - 2 ? -1 : length)
          : shortest || position === length - 1 || position === length - 2 ? position : length;
        return position === length ? -1 : shortest && !suffix ? position + 1 : length;
      });
      assert.deepEqual([...result], expected);
      assert.ok(observed.reads - start <= 1_000_000 - work.remaining + length + 1);
    }
  });
}

test("scheduler cancellation preserves its reason and stops row visits immediately", async t => {
  const controller = new AbortController();
  const work = workFor(controller.signal);
  const match = await compilePattern("+(a|aa)", work, false, true);
  const observed = observeRows(t);
  const reason = new Error("cancelled at extglob checkpoint");
  let atAbort = -1;
  let checkpoints = 0;
  work.steps = 0;
  registerYieldCheckpoint(work.signal, () => {
    checkpoints++;
    if (observed.reads >= 128) {
      atAbort = observed.reads;
      controller.abort(reason);
    }
  });
  await assert.rejects(async () => match("a".repeat(128)), error => error === reason);
  assert.ok(checkpoints >= 2);
  assert.equal(observed.reads, atAbort);
  assert.ok(atAbort >= 128 && atAbort <= 256);
});
