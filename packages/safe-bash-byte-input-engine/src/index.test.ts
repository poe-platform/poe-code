import assert from "node:assert/strict";
import { test } from "node:test";
import { ByteInputBudget, resolveInputLimit } from "./index.js";
import { toByteSource } from "safe-bash-contracts";
test("all source chunks share one admission budget", async () => { const budget = new ByteInputBudget(3); await assert.rejects(async () => { for await (const chunk of budget.read(toByteSource("four"), new AbortController().signal)) void chunk; }); });

for (const failure of [new Error("host input limit"), undefined, null, false, 0, ""]) {
  test(`host rejection stays latched for ${String(failure)}`, async () => {
    const signal = new AbortController().signal;
    const checked: number[] = [];
    const budget = new ByteInputBudget(Infinity, {
      maxBytes: 1,
      check(bytes) {
        checked.push(bytes);
        if (checked.length === 1) throw failure;
      },
    });
    const rejectsOriginal = async (source: ReturnType<typeof toByteSource>) => {
      let rejected = false;
      try {
        for await (const ignoredChunk of budget.read(source, signal)) assert.fail("rejected bytes escaped");
      } catch (error) {
        rejected = true;
        assert.equal(error, failure);
      }
      assert.equal(rejected, true);
    };
    await rejectsOriginal(toByteSource("ab"));
    let pulled = false;
    await rejectsOriginal((async function* () { pulled = true; yield new Uint8Array([1]); })());
    await rejectsOriginal(toByteSource(""));
    assert.throws(() => budget.assertOpen(signal), error => error === failure);
    assert.equal(pulled, false);
    assert.deepEqual(checked, [2]);
  });
}

test("local failures stay latched and successful reads retain cumulative accounting", async () => {
  const signal = new AbortController().signal;
  const checked: number[] = [];
  const budget = new ByteInputBudget(3, { maxBytes: 3, check(bytes) { checked.push(bytes); } });
  const admitted: number[] = [];
  for (const input of ["ab", "", "c"]) {
    for await (const chunk of budget.read(toByteSource(input), signal)) admitted.push(...chunk);
  }
  assert.deepEqual(admitted, [97, 98, 99]);
  assert.deepEqual(checked, [2, 3]);
  budget.assertOpen(signal);
  await assert.rejects(async () => {
    for await (const ignoredChunk of budget.read(toByteSource("d"), signal)) assert.fail("over-limit bytes escaped");
  }, { code: "EFBIG" });
  assert.throws(() => budget.assertOpen(signal), { code: "EFBIG" });
  await assert.rejects(async () => {
    for await (const ignoredChunk of budget.read(toByteSource(""), signal)) assert.fail("failed budget reopened");
  }, { code: "EFBIG" });
  assert.deepEqual(checked, [2, 3]);
});

for (const limit of [NaN, -Infinity, -1, -0.5, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
  test(`invalid input limit ${String(limit)} is rejected before reading`, () => {
    const expected = {
      name: "RangeError",
      message: "maxInputBytes must be a nonnegative safe integer or Infinity",
    };
    assert.throws(() => resolveInputLimit({ limits: { maxInputBytes: limit } }), expected);
    assert.throws(() => new ByteInputBudget(limit), expected);
  });
}

for (const limit of [0, 1, Number.MAX_SAFE_INTEGER, Infinity]) {
  test(`valid input limit ${String(limit)} preserves byte admission`, async () => {
    assert.equal(resolveInputLimit({ limits: { maxInputBytes: limit } }), limit);
    const budget = new ByteInputBudget(limit);
    assert.equal(budget.maxInputBytes, limit);
    const signal = new AbortController().signal;
    const admitted: number[] = [];
    for await (const chunk of budget.read(toByteSource(""), signal)) admitted.push(...chunk);
    assert.equal(admitted.length, 0);
    if (limit === 0) {
      await assert.rejects(async () => {
        for await (const chunk of budget.read(toByteSource("a"), signal)) {
          admitted.push(...chunk);
        }
      }, { code: "EFBIG" });
      assert.equal(admitted.length, 0);
    } else {
      for await (const chunk of budget.read(toByteSource("a"), signal)) admitted.push(...chunk);
      assert.deepEqual(admitted, [97]);
    }
  });
}

for (const reason of [new Error("cancel during admission"), undefined, null, false, 0, ""]) {
  test(`host cancellation prevents delivery for ${String(reason)}`, async () => {
    const controller = new AbortController();
    const checked: number[] = [];
    const budget = new ByteInputBudget(1, {
      maxBytes: 1,
      check(bytes) {
        checked.push(bytes);
        controller.abort(reason);
      },
    });
    let pulls = 0;
    let cleanups = 0;
    let delivered = 0;
    const source = (async function* () {
      try {
        pulls++;
        yield new Uint8Array([65]);
        pulls++;
      } finally {
        cleanups++;
      }
    })();
    const reader = budget.read(source, controller.signal)[Symbol.asyncIterator]();
    await assert.rejects(async () => {
      const result = await reader.next();
      if (!result.done) delivered++;
    }, error => error === controller.signal.reason);
    assert.equal(controller.signal.aborted, true);
    assert.equal(delivered, 0);
    assert.equal(pulls, 1);
    assert.equal(cleanups, 1);
    assert.deepEqual(checked, [1]);
    assert.equal((await reader.next()).done, true);
    assert.equal(pulls, 1);
    assert.equal(cleanups, 1);
  });
}

test("host admission without cancellation delivers the original chunk", async () => {
  const controller = new AbortController();
  const chunk = new Uint8Array([65]);
  const checked: number[] = [];
  const budget = new ByteInputBudget(1, {
    maxBytes: 1,
    check(bytes) { checked.push(bytes); },
  });
  let cleanups = 0;
  const reader = budget.read((async function* () {
    try {
      yield chunk;
    } finally {
      cleanups++;
    }
  })(), controller.signal)[Symbol.asyncIterator]();
  const result = await reader.next();
  assert.equal(result.done, false);
  assert.equal(result.value, chunk);
  assert.deepEqual(checked, [1]);
  assert.equal(controller.signal.aborted, false);
  assert.equal((await reader.next()).done, true);
  assert.equal(cleanups, 1);
});

for (const otherRead of ["failure", "success", "none"] as const) {
  test(`pending EOF observes shared budget after ${otherRead}`, async () => {
    const signal = new AbortController().signal;
    const budget = new ByteInputBudget(otherRead === "success" ? 1 : 0);
    let finish!: (result: IteratorResult<Uint8Array>) => void;
    const eof = new Promise<IteratorResult<Uint8Array>>(resolve => { finish = resolve; });
    let started!: () => void;
    const reading = new Promise<void>(resolve => { started = resolve; });
    let pulls = 0;
    const source = {
      [Symbol.asyncIterator]() {
        return {
          next() {
            pulls++;
            started();
            return eof;
          },
        };
      },
    };
    const reader = budget.read(source, signal)[Symbol.asyncIterator]();
    const pending = reader.next();
    await reading;
    let failure: unknown;
    const delivered: number[] = [];
    if (otherRead !== "none") {
      const consume = async () => {
        for await (const chunk of budget.read(toByteSource("a"), signal)) delivered.push(...chunk);
      };
      if (otherRead === "failure") {
        await assert.rejects(consume, error => {
          assert.equal((error as { code: string }).code, "EFBIG");
          failure = error;
          return true;
        });
        assert.throws(() => budget.assertOpen(signal), error => error === failure);
      } else {
        await consume();
      }
    }
    finish({ done: true, value: undefined });
    if (otherRead === "failure") {
      await assert.rejects(pending, error => error === failure);
    } else {
      assert.deepEqual(await pending, { done: true, value: undefined });
      budget.assertOpen(signal);
    }
    assert.deepEqual(delivered, otherRead === "success" ? [97] : []);
    assert.equal(pulls, 1);
    assert.deepEqual(await reader.next(), { done: true, value: undefined });
    assert.equal(pulls, 1);
  });
}
