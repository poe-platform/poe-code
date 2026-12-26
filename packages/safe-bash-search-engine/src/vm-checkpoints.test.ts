import assert from "node:assert/strict";
import test from "node:test";
import { EreLedger } from "safe-bash-regex-engine/ere/limits";
import { prepareErgonomicRegex, type Match } from "./ergonomic-regex.js";

const config = { kind: "grep", fixed: false, extended: true, perl: true, caseMode: "sensitive", whole: false, word: false, nullData: false } as const;
const encoder = new TextEncoder();

for (const count of [10, 100]) test(`lookbehind checks budgets without synchronous yields for ${count} rows`, t => {
  const prepared = prepareErgonomicRegex(["(?<= )needle$"], config);
  if (prepared.mode !== "vm") assert.fail("expected VM");
  const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
  const checkpoint = t.mock.method(ledger, "checkpoint");
  let yields = 0;
  let matches = 0;
  for (let i = 0; i < count; i++) {
    const bytes = encoder.encode(`row ${String(i).padStart(6, "0")}${i % 10 === 0 ? " needle" : " hayhay"}`);
    // Observe internal generator traffic without exposing a consumer API.
    const execution: Generator<Promise<void>, Match[]> = prepared.vm["matchSteps"](bytes, false, ledger);
    let step = execution.next();
    while (!step.done) {
      yields++;
      step = execution.next();
    }
    assert.deepEqual(step.value, i % 10 === 0 ? [{ start: 11, end: 17 }] : []);
    matches += step.value.length;
  }
  assert.equal(matches, count / 10);
  assert.equal(checkpoint.mock.callCount(), count * 162);
  assert.deepEqual(ledger.usage, {
    patternBytes: 0, subjectBytes: 0, work: count / 10 * 1057,
    states: count / 10 * 1315, allocationUnits: count / 10 * 16056,
    captureBytes: 0, captureSlots: 0,
  });
  assert.equal(yields, 0);
});

for (const [pattern, input] of [
  ["(?<= )needle$", "row 000000 needle"],
  ["needle$", "x".repeat(300) + "needle"],
  ["(?i)needle$", "x".repeat(300) + "NEEDLE"],
  ["(?<=(a))b(?=(c))", "abc"],
  ["(a)\\1", "aa"],
] as const) test(`VM propagates checkpoint promises and preserves accounting for ${pattern}`, async t => {
  const prepared = prepareErgonomicRegex([pattern], { ...config, captures: true, forceVm: true });
  if (prepared.mode !== "vm") assert.fail("expected VM");
  const bytes = encoder.encode(input);
  const ledger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
  const synchronous = t.mock.method(ledger, "checkpoint");
  const execution = prepared.vm["matchSteps"](bytes, true, ledger);
  const expected = execution.next();
  assert.equal(expected.done, true);

  const asyncLedger = new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
  let pending: Promise<void> | undefined;
  const checkpoint = t.mock.method(asyncLedger, "checkpoint", () => {
    assert.equal(pending, undefined, "matching must suspend until the checkpoint is awaited");
    pending = Promise.resolve().then(() => { pending = undefined; });
    return pending;
  });
  let yields = 0;
  const asynchronous = prepared.vm["matchSteps"](bytes, true, asyncLedger);
  let step = asynchronous.next();
  while (!step.done) {
    assert.ok(pending);
    assert.equal(step.value, pending);
    yields++;
    await step.value;
    step = asynchronous.next();
  }
  assert.ok(yields > 0);
  assert.equal(yields, checkpoint.mock.callCount());
  assert.equal(yields, synchronous.mock.callCount());
  assert.deepEqual(step.value, expected.value);
  assert.deepEqual(asyncLedger.usage, ledger.usage);
});
