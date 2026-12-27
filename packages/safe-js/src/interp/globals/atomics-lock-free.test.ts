import { expect, it } from "vitest";
import { run } from "../../run.js";

it.each([1.1, 1.9, 2.1, 2.9, 4.5, 8.9])("truncates lock-free size %s before the platform query", async size => {
  expect(await run(`return Atomics.isLockFree(${size}) === Atomics.isLockFree(${Math.trunc(size)});`))
    .toMatchObject({ok: true, returnValue: true});
});

it("always reports four-byte operations as lock-free", async () => {
  expect(await run('return [4, 4.5, "4.9"].map(size => Atomics.isLockFree(size));'))
    .toMatchObject({ok: true, returnValue: [true, true, true]});
});

it("rejects unsupported integer sizes without wrapping or taking absolute values", async () => {
  expect(await run(`return [undefined, null, NaN, 0, -0, 0.9, -0.9, -4.5, 3.9,
    16, Infinity, -Infinity, 4294967300, 9007199254740991].map(size => Atomics.isLockFree(size));`))
    .toMatchObject({ok: true, returnValue: Array(14).fill(false)});
});

it("performs number-hinted coercion once before truncating", async () => {
  expect(await run(`const log = [];
    const size = { [Symbol.toPrimitive](hint) { log.push(hint); return "4.9"; } };
    const result = Atomics.isLockFree(size);
    return [result, log];`))
    .toMatchObject({ok: true, returnValue: [true, ["number"]]});
});

it("preserves ordinary conversion order", async () => {
  expect(await run(`const log = [];
    const result = Atomics.isLockFree({
      valueOf() { log.push("valueOf"); return {}; },
      toString() { log.push("toString"); return "4.9"; }
    }); return [result, log];`))
    .toMatchObject({ok: true, returnValue: [true, ["valueOf", "toString"]]});
});

it("preserves thrown coercion values", async () => {
  expect(await run(`const marker = {}; let calls = 0;
    try { Atomics.isLockFree({ valueOf() { calls++; throw marker; } }); }
    catch (error) { return [error === marker, calls]; }`))
    .toMatchObject({ok: true, returnValue: [true, 1]});
});

it.each(["1n", "Symbol()", "{ [Symbol.toPrimitive]() { return 4n; } }"])(
  "rejects non-number coercion for %s", async size => {
    expect(await run(`try { Atomics.isLockFree(${size}); } catch (error) { return error.name; }`))
      .toMatchObject({ok: true, returnValue: "TypeError"});
  }
);
