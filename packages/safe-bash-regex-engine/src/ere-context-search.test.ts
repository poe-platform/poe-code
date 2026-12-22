import assert from "node:assert/strict";
import { test } from "node:test";
import { EreLedger } from "./ere/limits.js";
import { compileEre } from "./ere/syntax.js";
import { matchEre, prepareUtf8EreSubject } from "./ere/matcher.js";

test("context search rejects an absent literal within a linear work budget", async () => {
  const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity }, { work: 100000 });
  const program = await compileEre(String.raw`.{0,170}56\.33.{0,170}`, ledger);
  const prepare = await prepareUtf8EreSubject(new TextEncoder().encode("<div>55.33</div>".repeat(250)), ledger);
  assert.equal(await prepare(program)(0), undefined);
});

test("bounded context search skips distant impossible starting positions", async () => {
  const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity }, { work: 2000000 });
  const program = await compileEre(String.raw`.{0,170}56\.33.{0,170}`, ledger);
  const prepare = await prepareUtf8EreSubject(new TextEncoder().encode("x".repeat(100000) + "56.33" + "y".repeat(171)), ledger);
  assert.deepEqual(await prepare(program)(0), { start: 99830, end: 100175 });
});

for (const [pattern, subject, expected, insensitive] of [
  [".{0,2}ab.{0,2}", "zzxxabyyqq", "xxabyy", false],
  [".{1,2}ab", "ab", undefined, false],
  [".*ab", "xxabyyab", "xxabyyab", false],
  [".{0,2}ab|xy", "xy", "xy", false],
  [".{0,2}(ab)?xy", "xy", "xy", false],
  [".{0,2}ab(c)", "zabc", "zabc", false],
  [".{0,2}ab", "AB", "AB", true],
  [".{0,2}ab", "axxb", undefined, false],
  [".{0,2}abz", "abxxxxxabz", "xxabz", false],
  [".{2,3}ab", "abxabc", "abxab", false],
  [".{0}ab", "xxxab", "ab", false],
] as const) test(`context precheck preserves matching: ${pattern} / ${subject}`, async () => {
  const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
  const program = await compileEre(pattern, ledger, undefined, insensitive);
  assert.equal((await matchEre(program, subject, ledger)).values[0], expected);
  const prepare = await prepareUtf8EreSubject(new TextEncoder().encode(subject), ledger);
  const span = await prepare(program)(0);
  assert.equal(span && subject.slice(span.start, span.end), expected);
});

test("context precheck preserves UTF-8 spans and later search cursors", async () => {
  const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
  const program = await compileEre(String.raw`.{0,2}56\.33.{0,1}`, ledger, undefined, false, { ranges: true, classes: true, unicode: true }, true);
  const prepare = await prepareUtf8EreSubject(new TextEncoder().encode("x😀56.33🌿z"), ledger, undefined, false, false, true);
  assert.deepEqual(await prepare(program)(0), { start: 0, end: 14 });
  assert.equal(await prepare(program)(10), undefined);
  const ascii = await compileEre(".{0,2}ab", ledger);
  const find = (await prepareUtf8EreSubject(new TextEncoder().encode("ab zzab"), ledger))(ascii);
  assert.deepEqual(await find(0), { start: 0, end: 2 });
  assert.deepEqual(await find(2), { start: 3, end: 7 });
});

test("bounded context skipping counts Unicode scalars", async () => {
  const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
  const program = await compileEre(".{0,2}ab", ledger, undefined, false, { ranges: true, classes: true, unicode: true }, true);
  const prepare = await prepareUtf8EreSubject(new TextEncoder().encode("😀".repeat(1000) + "ab"), ledger, undefined, false, false, true);
  assert.deepEqual(await prepare(program)(0), { start: 3992, end: 4002 });
});

test("absent context literal scanning retains limits and cancellation", async () => {
  const bounds = { maxExpansionBytes: Infinity, maxExpansionFields: Infinity };
  const ledger = new EreLedger(bounds);
  const program = await compileEre(".{0,170}needle", ledger);
  const subject = "x".repeat(20000);
  const limited = new EreLedger(bounds, { work: 100000 });
  const limitedProgram = await compileEre(".{0,170}needle", limited);
  const limitedFind = (await prepareUtf8EreSubject(new TextEncoder().encode(subject), limited))(limitedProgram);
  await assert.rejects(limitedFind(0), /work/);
  const reason = new Error("cancel context scan");
  const controller = new AbortController();
  const find = (await prepareUtf8EreSubject(new TextEncoder().encode(subject), ledger, controller.signal))(program);
  const abort = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(find(0), error => error === reason);
  } finally {
    clearImmediate(abort);
  }
});
