import assert from "node:assert/strict";
import test from "node:test";
import { matchExprSteps } from "./bre-engine.js";
import { createBoundedRegexProvider } from "./execution/bounded-provider.js";
import { RegexExecutor } from "./execution/portable.js";
import { exprMatchCeilings, type ExprMatchDescriptor } from "./execution/protocol.js";

// Scalar BRE contract: Unicode ranges use code-point ordering; result offsets are bytes.
for (const [pattern, subject, end] of [
  ["[[.a.]]", "a", 1], ["[[=a=]]", "a", 1],
  ["[[=a=]]", "A", null], ["[[.é.]]", "é", 2],
  ["[[=é=]]", "é", 2], ["[é-ê]", "ê", 2],
  ["[[.é.]-[.ê.]]", "é", 2], ["[é-ê]", "ë", null],
  ["[[:alpha:]]", "é", 2], ["[[:alpha:]]", "😀", null],
  ["[^[:alpha:]]", "😀", 4], ["[[:digit:]]", "١", null],
  ["[[:alpha:]]", "aé", 1], ["[a-z]", "b", 1],
] as const) test(`expr bracket ${pattern} on ${subject}`, async context => {
  const executor = new RegexExecutor(createBoundedRegexProvider());
  context.after(() => executor.dispose());
  const session = executor.open(new AbortController().signal);
  context.after(() => session.close());
  const result = await session.matchExpr({
    kind: "expr-match", pattern: new TextEncoder().encode(pattern),
    profile: "utf8-scalar", limits: exprMatchCeilings,
  }, new TextEncoder().encode(subject));
  assert.equal(result.matched, end !== null);
  assert.deepEqual(result.overall, end === null ? null : { start: 0, end });
});

test("expr Unicode brackets preserve capture offsets, work limits and UTF-8 validation", () => {
  const descriptor: ExprMatchDescriptor = {
    kind: "expr-match", pattern: new TextEncoder().encode("\\([[:alpha:]]\\)"),
    profile: "utf8-scalar", limits: exprMatchCeilings,
  };
  const subject = new TextEncoder().encode("é");
  const run = (selected = descriptor) => {
    const execution = matchExprSteps(selected, subject);
    let step = execution.next();
    while (!step.done) step = execution.next();
    return step.value;
  };
  const result = run();
  assert.deepEqual(result.capture, { start: 0, end: 2 });
  assert.equal(run({ ...descriptor, limits: { ...exprMatchCeilings, maxSteps: result.steps } }).matched, true);
  assert.throws(() => run({ ...descriptor, limits: { ...exprMatchCeilings, maxSteps: result.steps - 1 } }), { category: "limit" });
  assert.equal(run({ ...descriptor, profile: "byte" }).matched, false);
  assert.throws(() => run({ ...descriptor, pattern: Uint8Array.of(255) }), { category: "unsupported" });
  for (const pattern of ["[[.ab.]]", "[[=ab=]]", "[[:alpha:]-z]", "[a-[:alpha:]]"]) {
    assert.throws(() => run({ ...descriptor, pattern: new TextEncoder().encode(pattern) }), { category: "syntax" });
  }
});
