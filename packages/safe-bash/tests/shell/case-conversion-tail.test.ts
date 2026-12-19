import assert from "node:assert/strict";
import test from "node:test";
import { shellValueBytes, shellValueFromBytes, type ValueAllocation } from "../../src/contracts/value.js";
import { trimParameter } from "../../src/shell/parameter-trim.js";

for (const operator of ["^", ","]) for (const pattern of ["", "?", "[aA]", "[z]"]) {
  test(`${operator}${pattern} uses bounded views for an untouched suffix`, async context => {
    const subarray = Uint8Array.prototype.subarray;
    let views = 0;
    context.mock.method(Uint8Array.prototype, "subarray", function (this: Uint8Array, start?: number, end?: number) {
      if (this.length >= 1024) views++;
      return subarray.call(this, start, end);
    });
    const counts: number[] = [];
    for (const length of [1024, 65536]) {
      const first = operator === "^" ? "a" : "A";
      const suffix = "b".repeat(length) + "é";
      views = 0;
      const result = await trimParameter(first + suffix, [{ value: pattern, literal: false }], operator, false, {
        remaining: 10_000_000, signal: new AbortController().signal,
        exhausted() { assert.fail("unexpected limit"); },
      });
      counts.push(views);
      assert.deepEqual(shellValueBytes(result), new TextEncoder().encode((pattern === "[z]" ? first : operator === "^" ? "A" : "a") + suffix));
    }
    context.diagnostic(`subarray calls: ${counts.join(", ")}`);
    assert.ok(counts.every(count => count <= 8), `views must stay bounded as the suffix grows: ${counts}`);
  });
}

for (const byteMode of [false, true]) for (const pattern of ["?", "*"]) {
  test(`first-character conversion preserves byte boundaries: ${pattern}, byteMode=${byteMode}`, async () => {
    for (const [hex, upper, lower] of [
      ["", "", ""],
      ["61", "41", "61"],
      ["c8bf61ff", "e2b1be61ff", "c8bf61ff"],
      ["c4b041ff", "c4b041ff", "6941ff"],
      ["f09090a8c3a941", "f0909080c3a941", "f09090a8c3a941"],
      ["e1be8061", "e1be8861", "e1be8061"],
      ["ff6141", "ff6141", "ff6141"],
      ["c36141", "c36141", "c36141"],
      ["f0909061", "f0909061", "f0909061"],
      ["61ffc341", "41ffc341", "61ffc341"],
      ["41ffc361", "41ffc361", "61ffc361"],
    ] as const) for (const operator of ["^", ","]) {
      const expected = byteMode && Number.parseInt(hex.slice(0, 2), 16) >= 128 ? hex : operator === "^" ? upper : lower;
      const result = await trimParameter(shellValueFromBytes(Buffer.from(hex, "hex")), [{ value: pattern, literal: false }], operator, byteMode, {
        remaining: 10_000, signal: new AbortController().signal,
        exhausted() { assert.fail("unexpected limit"); },
      });
      assert.equal(Buffer.from(shellValueBytes(result)).toString("hex"), expected, `${hex}${operator}`);
    }
  });
}

for (const pattern of ["?", "*"]) test(`first-character ${pattern} conversion charges work for the suffix and remains cancellable`, async () => {
  const value = "a" + "b".repeat(4096);
  const parts = [{ value: pattern, literal: false }];
  const reason = new Error("work limit");
  await assert.rejects(trimParameter(value, parts, "^", false, {
    remaining: 512, signal: new AbortController().signal, exhausted() { throw reason; },
  }), error => error === reason);

  const controller = new AbortController();
  const cancelled = new Error("cancelled");
  const pending = trimParameter(value, parts, "^", false, {
    remaining: 100_000, signal: controller.signal, exhausted() { assert.fail("unexpected limit"); },
  });
  const timer = setImmediate(() => controller.abort(cancelled));
  try { await assert.rejects(pending, error => error === cancelled); }
  finally { clearImmediate(timer); }
});

for (const pattern of ["?", "*"]) for (const [operator, first, converted] of [["^", "ȿ", "Ȿ"], [",", "İ", "i"]] as const) {
  test(`${operator}${pattern} admits the converted prefix and entire suffix before output allocation`, async () => {
    const value = first + "b".repeat(4096);
    const expected = new TextEncoder().encode(converted + "b".repeat(4096));
    const reservations: number[] = [];
    const allocation: ValueAllocation = { assertOpen() {}, reserve(bytes) { reservations.push(bytes); return { commit() {}, release() {} }; } };
    const reason = new Error("output byte limit");
    const work = {
      remaining: 100_000, signal: new AbortController().signal,
      exhausted() { throw reason; }, allocation,
    };
    await assert.rejects(trimParameter(value, [{ value: pattern, literal: false }], operator, false, work, allocation, expected.length - 1), error => error === reason);
    assert.ok(!reservations.includes(expected.length + 64), "output must not be allocated before the complete size is admitted");
    const result = await trimParameter(value, [{ value: pattern, literal: false }], operator, false, work, allocation, expected.length);
    assert.deepEqual(shellValueBytes(result), expected);
    assert.ok(reservations.includes(expected.length + 64));
  });
}
