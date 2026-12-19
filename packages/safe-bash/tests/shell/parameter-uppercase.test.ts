import assert from "node:assert/strict";
import test from "node:test";
import { transformParameter } from "../../src/shell/parameter-transforms.js";
import { shellValueBytes, type ValueAllocation } from "../../src/contracts/value.js";
import { setup } from "./helpers.js";

for (const byteLocale of [true, false]) test(`uppercase converts distinct ASCII labels once in ${byteLocale ? "C" : "UTF-8"}`, async context => {
  const uppercase = context.mock.method(String.prototype, "toUpperCase");
  for (let index = 0; index < 128; index++) {
    const input = `item_${index}`;
    const reservations: number[][] = [];
    const allocation: ValueAllocation = {
      assertOpen() {},
      reserve(bytes, slots) { reservations.push([bytes, slots]); return { commit() {}, release() {} }; },
    };
    const work = {
      remaining: input.length * 2, steps: 0, signal: new AbortController().signal,
      exhausted() { assert.fail("ASCII conversion must not run a second sizing pass"); },
    };
    const output = await transformParameter(input, "U", { maximumBytes: input.length, byteLocale, allocation, work });
    assert.equal(output, `ITEM_${index}`);
    assert.equal(work.remaining, 0, "charge validation and conversion work");
    assert.deepEqual(reservations, [[input.length * 2 + 64, 1]], "reserve only the resulting string");
  }
  assert.equal(uppercase.mock.callCount(), 128);
});

for (const failure of ["bytes", "work", "allocation", "closed", "cancelled"] as const) {
  test(`uppercase checks ${failure} before materializing ASCII output`, async context => {
    const reason = new Error(failure);
    const uppercase = context.mock.method(String.prototype, "toUpperCase");
    const controller = new AbortController();
    if (failure === "cancelled") controller.abort(reason);
    const allocation: ValueAllocation = {
      assertOpen() { if (failure === "closed") throw reason; },
      reserve() { if (failure === "allocation") throw reason; assert.fail("limit must precede allocation"); },
    };
    await assert.rejects(transformParameter("item_1", "U", {
      maximumBytes: failure === "bytes" ? 5 : 6, byteLocale: true, allocation,
      work: { remaining: failure === "work" ? 6 : 12, steps: 0, signal: controller.signal, exhausted() { throw reason; } },
    }), error => error === reason);
    assert.equal(uppercase.mock.callCount(), 0);
  });
}

for (const [input, expected] of [
  ["", ""], ["a\0z\n", "A\0Z\n"], ["a".repeat(1024), "A".repeat(1024)],
  ["a".repeat(1025), "A".repeat(1025)], ["ßa", "ßA"], ["a\ud800", "A�"],
] as const) test(`uppercase preserves bytes across direct and general conversion (${JSON.stringify(input.slice(0, 8))}, ${input.length})`, async () => {
  const allocation: ValueAllocation = { assertOpen() {}, reserve() { return { commit() {}, release() {} }; } };
  const output = await transformParameter(input, "U", {
    maximumBytes: 2048, byteLocale: false, allocation,
    work: { remaining: 10_000, signal: new AbortController().signal, exhausted() { assert.fail("unexpected limit"); } },
  });
  assert.deepEqual(shellValueBytes(output), new TextEncoder().encode(expected));
});

for (const locale of ["C", "C.UTF-8"]) test(`uppercase preserves all distinct array labels in ${locale}`, async context => {
  const { shell } = setup({ env: { LC_ALL: locale } });
  context.after(() => shell.dispose());
  const result = await shell.exec('a=(item_{1..256}); args "${a[@]@U}"');
  assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
  assert.deepEqual(JSON.parse(result.stdout), Array.from({ length: 256 }, (_, index) => `ITEM_${index + 1}`));
});
