import assert from "node:assert/strict";
import { test } from "node:test";
import { ByteInputBudget } from "./index.js";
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
