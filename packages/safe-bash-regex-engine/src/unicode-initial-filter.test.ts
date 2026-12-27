import assert from "node:assert/strict";
import { test } from "node:test";
import { EreLedger } from "./ere/limits.js";
import { compileEre } from "./ere/syntax.js";
import { prepareUtf8EreSubject, warmEreProgram } from "./ere/matcher.js";

const bounds = { maxExpansionBytes: Infinity, maxExpansionFields: Infinity };
const finite = { work: 1_000_000, states: 1_000_000, allocationUnits: 1_000_000 };
const encode = (text: string) => new TextEncoder().encode(text);

for (const [pattern, input] of [
  ["target.*[0-9]+", "界🙂"], ["注文.*商品", "plain"],
  ["(target|注文).*", "plain"], ["^target", "界🙂"], ["target?x", "界🙂"],
] as const) {
  test(`Unicode impossible starts avoid matcher states: ${pattern}`, async () => {
    const ledger = new EreLedger(bounds);
    const program = await compileEre(pattern, ledger, undefined, false, { ranges: true, classes: true, unicode: true }, true);
    const subject = await prepareUtf8EreSubject(encode(input.repeat(100)), ledger, undefined, false, false, true, true);
    const before = ledger.usage.states;
    assert.equal(await subject(program)(0), undefined);
    assert.equal(ledger.usage.states - before, 0);
  });
}

for (const [pattern, text, expected, insensitive] of [
  ["target.*[0-9]+", "日本語 target🙂42", "target🙂42", false],
  ["注文.*商品", "東京 注文した商品", "注文した商品", false],
  ["😀+", "東京😀😀!", "😀😀", false],
  ["a*", "東京", "", false],
  ["$", "東京", "", false],
  ["^$", "", "", false],
  ["^target", "東京 target", undefined, false],
  ["^東京", "東京 target", "東京", false],
  ["(注文|target).*", "東京 target🙂42", "target🙂42", false],
  ["(x|)target", "東京 target", "target", false],
  ["a?target", "東京 atarget", "atarget", false],
  ["(a*|東京)", "東京 target", "東京", false],
  ["[[:alpha:]]+", "🙂東京", "東京", false],
  ["[東西]+", "🙂東京", "東", false],
  ["[^x]+", "🙂東京x", "🙂東京", false],
  ["[a-z]+", "東京 target", "target", false],
  ["[K]+", "K", "K", true],
  ["k+", "Kk", "Kk", true],
  ["K+", "kk", "kk", true],
  ["Σ+", "σςΣ", "σςΣ", true],
  ["(target)\\1", "東京 targettarget", "targettarget", false],
] as const) {
  test(`Unicode initial filtering preserves ${pattern} on ${JSON.stringify(text)}`, async () => {
    for (const limits of [undefined, finite]) {
      const ledger = new EreLedger(bounds, limits);
      const program = await compileEre(pattern, ledger, undefined, insensitive, { ranges: true, classes: true, unicode: true }, true);
      await warmEreProgram(program);
      const bytes = encode(text);
      const subject = await prepareUtf8EreSubject(bytes, ledger, undefined, false, false, true, true);
      const span = await subject(program)(0);
      if (expected === undefined) assert.equal(span, undefined);
      else {
        assert.ok(span);
        assert.deepEqual(bytes.slice(span.start, span.end), encode(expected));
        if (pattern === "$") assert.deepEqual(span, { start: bytes.length, end: bytes.length });
      }
    }
  });
}

for (const pattern of ["target.*", "^target", "missing|target", "a*", ".*", "[[:alpha:]]+"]) {
  test(`Unicode initial filtering preserves malformed bytes: ${pattern}`, async () => {
    const bytes = Uint8Array.from([0xff, 0xc0, 0xaf, ...encode("🙂target"), 0xed, 0xa0, 0x80, 0, 0xe2]);
    const results = [];
    for (const limits of [finite, undefined]) {
      const ledger = new EreLedger(bounds, limits);
      const program = await compileEre(pattern, ledger, undefined, false, { ranges: true, classes: true, unicode: true }, true);
      const subject = await prepareUtf8EreSubject(bytes, ledger, undefined, false, false, true, true);
      results.push(await subject(program)(0));
    }
    assert.deepEqual(results[1], results[0]);
  });
}

for (const resource of ["work", "states", "allocationUnits"] as const) {
  test(`finite ${resource} preserves exact Unicode accounting after an unlimited match`, async () => {
    for (const [pattern, expected] of [
      ["target.*[0-9]+", { work: 532, states: 40, allocationUnits: 1308 }],
      ["absent.*[0-9]+", { work: 507, states: 29, allocationUnits: 1399 }],
    ] as const) {
      for (const limits of [undefined, { [resource]: 1_000_000 }]) {
        const ledger = new EreLedger(bounds, limits);
        const program = await compileEre(pattern, ledger, undefined, false, { ranges: true, classes: true, unicode: true }, true, true);
        const before = ledger.usage;
        const subject = await prepareUtf8EreSubject(encode("日本語 target🙂42"), ledger, undefined, false, false, true, true);
        await subject(program)(0);
        if (limits) assert.deepEqual(Object.fromEntries(Object.entries(ledger.usage).map(([key, value]) =>
          [key, value - before[key as keyof typeof before]])), {
          patternBytes: 0, subjectBytes: 22, ...expected, captureBytes: 0, captureSlots: 0,
        });
      }
    }
  });
}

test("Unicode impossible-start scans remain cancellable with frozen clocks", async context => {
  context.mock.method(performance, "now", () => 0);
  context.mock.method(Date, "now", () => 0);
  const ledger = new EreLedger(bounds);
  const program = await compileEre("absent.*[0-9]+", ledger, undefined, false, { ranges: true, classes: true, unicode: true }, true);
  const controller = new AbortController();
  const subject = await prepareUtf8EreSubject(encode("界🙂".repeat(30_000)), ledger, controller.signal, false, false, true, true);
  const before = ledger.usage.work;
  const reason = new Error("cancel Unicode no-match");
  const host = setImmediate(() => controller.abort(reason));
  try { await assert.rejects(subject(program)(0), error => error === reason); }
  finally { clearImmediate(host); }
  assert.ok(ledger.usage.work - before <= 16_384 + 512);
});
