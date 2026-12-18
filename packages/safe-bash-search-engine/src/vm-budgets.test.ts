import assert from "node:assert/strict";
import test from "node:test";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { prepareErgonomicRegex } from "./ergonomic-regex.js";

const config = { kind: "grep", fixed: false, extended: true, perl: true, caseMode: "sensitive", whole: false, word: false, nullData: false } as const;
const unlimited = {
  maxWorkers: Infinity, maxPatterns: Infinity, maxPatternBytes: Infinity, maxRows: Infinity,
  maxInputBytes: Infinity, maxWork: Infinity, maxStates: Infinity, maxAllocationUnits: Infinity,
  maxResultBytes: Infinity, maxMatchesPerLine: Infinity, maxTotalMatches: Infinity,
};
const encoder = new TextEncoder();

for (const [limit, pattern, input, all] of [
  ["maxInputBytes", "a(?=b)", "ab", false],
  ["maxWork", "a(?=b)", "ab", false],
  ["maxPatternBytes", "a(?=b)", "ab", false],
  ["maxStates", "a(?=b)", "ab", false],
  ["maxAllocationUnits", "a(?=b)", "ab", false],
  ["maxResultBytes", "a(?=b)", "ab", false],
  ["maxMatchesPerLine", "a(?=b)", "abab", true],
  ["maxTotalMatches", "a(?=b)", "abab", true],
] as const) test(`VM enforces ${limit} before returning matches`, async () => {
  const prepared = prepareErgonomicRegex([pattern], config);
  assert.equal(prepared.mode, "vm");
  if (prepared.mode !== "vm") return;
  const rows = [{ bytes: encoder.encode(input), all, terminated: true }];
  await assert.rejects(prepared.vm.batch(rows, [pattern], { ...unlimited, [limit]: 1 }, new AbortController().signal), /limit exceeded/u);
  assert.deepEqual(await prepared.vm.batch(rows, [pattern], unlimited, new AbortController().signal), [
    all ? [{ start: 0, end: 1 }, { start: 2, end: 3 }] : [{ start: 0, end: 1 }],
  ]);
});

test("VM input and row budgets cover the entire batch", async () => {
  const pattern = "a(?=b)";
  const prepared = prepareErgonomicRegex([pattern], config);
  if (prepared.mode !== "vm") assert.fail("expected VM");
  const rows = Array.from({ length: 2 }, () => ({ bytes: encoder.encode("ab"), all: false, terminated: true }));
  for (const limits of [{ ...unlimited, maxInputBytes: 3 }, { ...unlimited, maxRows: 1 }]) {
    await assert.rejects(prepared.vm.batch(rows, [pattern], limits, new AbortController().signal), /limit exceeded/u);
  }
});

test("nested lookahead consumes the work budget even without a match", async () => {
  const pattern = "a(?=b+c)";
  const prepared = prepareErgonomicRegex([pattern], config);
  if (prepared.mode !== "vm") assert.fail("expected VM");
  const rows = [{ bytes: encoder.encode("a" + "b".repeat(1000)), all: false, terminated: true }];
  // The budget admits the pattern and decoding; assertion execution exhausts it.
  await assert.rejects(prepared.vm.batch(rows, [pattern], { ...unlimited, maxWork: 1500 }, new AbortController().signal), /work/u);
  assert.deepEqual(await prepared.vm.batch(rows, [pattern], { ...unlimited, maxWork: 20000 }, new AbortController().signal), [[]]);
});

test("cooperative checkpoints do not restart a VM scan", async () => {
  const pattern = "a(?=b+)";
  const prepared = prepareErgonomicRegex([pattern], config);
  if (prepared.mode !== "vm") assert.fail("expected VM");
  const rows = [{ bytes: encoder.encode("a" + "b".repeat(1000)), all: false, terminated: true }];
  const controller = new AbortController();
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => { checkpoints++; });
  for (const signal of [new AbortController().signal, controller.signal]) {
    assert.deepEqual(await prepared.vm.batch(rows, [pattern], { ...unlimited, maxWork: 5000 }, signal), [[{ start: 0, end: 1 }]]);
  }
  assert.ok(checkpoints > 1);
});

test("VM yields for cancellation and retains the abort reason", async () => {
  const pattern = "a(?=b+)";
  const prepared = prepareErgonomicRegex([pattern], config);
  if (prepared.mode !== "vm") assert.fail("expected VM");
  const controller = new AbortController();
  const reason = new Error("stop this scan");
  const cancel = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(prepared.vm.batch([
      { bytes: encoder.encode("a" + "b".repeat(20000)), all: false, terminated: true },
    ], [pattern], unlimited, controller.signal), error => error === reason);
  } finally { clearImmediate(cancel); }
  assert.deepEqual(await prepared.vm.batch([
    { bytes: encoder.encode("ab"), all: false, terminated: true },
  ], [pattern], unlimited, new AbortController().signal), [[{ start: 0, end: 1 }]]);
});
