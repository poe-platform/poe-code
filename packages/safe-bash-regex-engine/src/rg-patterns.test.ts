import assert from "node:assert/strict";
import test from "node:test";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor } from "./execution/portable.js";
import type { SearchDescriptor } from "./execution/protocol.js";

const descriptor = (pattern: string): SearchDescriptor => ({
  kind: "rg", patterns: [pattern], fixed: false, case: "sensitive",
  whole: false, word: false, nullData: false,
});

// Rust-regex search contract: leftmost-first matches, Unicode classes, byte offsets.
for (const [pattern, subject, expected] of [
  ["\\d+", "123", [{ start: 0, end: 3 }]],
  ["[é]", "é", [{ start: 0, end: 2 }]],
  ["(a?)*", "aaa", [{ start: 0, end: 3 }]],
  ["[0-9]+", "x123y", [{ start: 1, end: 4 }]],
  ["\\d+", "é١٢!3", [{ start: 2, end: 6 }, { start: 7, end: 8 }]],
  ["(?i)[é]", "É", [{ start: 0, end: 2 }]],
  ["a|aa", "aa", [{ start: 0, end: 1 }, { start: 1, end: 2 }]],
  ["[a-z&&[^aeiou]]+", "hello", [{ start: 0, end: 1 }, { start: 2, end: 4 }]],
  ["\\d+", "abc", []],
  // Recorded Rust regex 1.12.3 CRLF results and scoped flag/boundary controls.
  ["(?mR)^a$", "a\r", [{ start: 0, end: 1 }]],
  ["(?mR:^a$)", "a\r\n", [{ start: 0, end: 1 }]],
  ["(?mR)^a$", "a\ra\r\na", [{ start: 0, end: 1 }, { start: 2, end: 3 }, { start: 5, end: 6 }]],
  ["(?mR)^$", "x\r\nx", []],
  ["(?mR)$", "\r\n", [{ start: 0, end: 0 }, { start: 2, end: 2 }]],
  ["(?mR)^", "\r\n", [{ start: 0, end: 0 }, { start: 2, end: 2 }]],
  ["(?R).", "\r", []],
  ["(?sR).", "\r", [{ start: 0, end: 1 }]],
  ["(?R:.).", "a\r", [{ start: 0, end: 2 }]],
  ["(?R)(?-R:.).", "\r\r", []],
  ["(?m)^a$", "a\n", [{ start: 0, end: 1 }]],
  ["(?m)^a$", "a\r\n", []],
  ["(?mR)^猫$", "😀\r\n猫\r", [{ start: 6, end: 9 }]],
] as const) test(`bounded rg ${pattern} on ${subject}`, async context => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  const session = executor.open(new AbortController().signal);
  context.after(async () => { await session.close(); await executor.close(); });
  for (let repeat = 0; repeat < 2; repeat++) for (const all of [false, true]) {
    assert.deepEqual(await session.run(descriptor(pattern), [
      { bytes: new TextEncoder().encode(subject), all, terminated: true },
    ]), [all ? expected : expected.slice(0, 1)]);
  }
});

for (const [options, pattern, subject] of [
  [{ maxWork: 300 }, "(a?)*z", "a".repeat(40)],
  [{ maxStates: 20 }, "a{100}", "a"],
  [{ maxAllocationUnits: 300 }, "(a?)*", "aaa"],
  [{ maxPatternBytes: 5 }, "[éé]", "é"],
  [{ maxMatchesPerLine: 1 }, "\\d", "12"],
  [{ maxTotalMatches: 1 }, "\\d", "12"],
  [{ maxResultBytes: 16 }, "\\d", "12"],
  [{ maxWork: 300 }, "(?mR)^(a?)*z$", "a".repeat(40) + "\r"],
  [{ maxMatchesPerLine: 1 }, "(?mR)^a$", "a\ra"],
] as const) test(`bounded rg retains ${Object.keys(options)[0]}`, async context => {
  const executor = new RegexExecutor(createBoundedRegexProvider(options));
  const session = executor.open(new AbortController().signal);
  context.after(async () => { await session.close(); await executor.close(); });
  await assert.rejects(session.run(descriptor(pattern), [
    { bytes: new TextEncoder().encode(subject), all: true, terminated: true },
  ]), /limit/);
});

for (const pattern of ["(?=a)a", "(a)\\1", "a\nb", "[\0]"]) test(`bounded rg rejects ${JSON.stringify(pattern)}`, async context => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  const session = executor.open(new AbortController().signal);
  context.after(async () => { await session.close(); await executor.close(); });
  await assert.rejects(session.run(descriptor(pattern), [
    { bytes: new TextEncoder().encode("aaa"), all: false, terminated: true },
  ]), /unsupported|non-NUL/);
});

test("bounded rg preserves whole-line, word, and pattern-order selection", async context => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  const session = executor.open(new AbortController().signal);
  context.after(async () => { await session.close(); await executor.close(); });
  const rows = ["a123b 45", "123"].map(subject => ({ bytes: new TextEncoder().encode(subject), all: true, terminated: true }));
  assert.deepEqual(await session.run({ ...descriptor("\\d+"), whole: true }, rows), [[], [{ start: 0, end: 3 }]]);
  assert.deepEqual(await session.run({ ...descriptor("\\d+"), word: true }, rows), [[{ start: 6, end: 8 }], [{ start: 0, end: 3 }]]);
  assert.deepEqual(await session.run({ ...descriptor("\\d+"), patterns: ["12", "\\d+"] }, rows.slice(1)), [[{ start: 0, end: 2 }, { start: 2, end: 3 }]]);
});

test("bounded rg matching yields to cancellation", async context => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  const controller = new AbortController();
  const session = executor.open(controller.signal);
  context.after(async () => { await session.close(); await executor.close(); });
  const reason = new Error("cancel rg matching");
  const pending = session.run(descriptor("(a?)*z"), [
    { bytes: new TextEncoder().encode("a".repeat(4000)), all: false, terminated: true },
  ]);
  const timer = setImmediate(() => controller.abort(reason));
  try { await assert.rejects(pending, error => error === reason); }
  finally { clearImmediate(timer); }
});
