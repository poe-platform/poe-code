import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { parseXml } from "@poe-code/safe-fs/core";
import { evaluateScalar } from "./evaluate.js";
import { XmlBudget, XmlQueryLimitError, resolveXmlQueryLimits } from "./limits.js";
import { parseQuery } from "./query.js";

for (const [source, expected] of [
  ["1 + 1", "2"],
  ["42", "42"],
  ["-(2 + 3) * 4 - 7 div 2 + 10 mod 3", "-22.5"],
  ["1 div 0", "Infinity"],
  ["-1 div 0", "-Infinity"],
  ["0 div 0", "NaN"],
  ["-0", "-0"],
  ["-0 * -1", "0"],
  ["1 div 3", "0.333333"],
  ["0.0000001", "1e-07"],
  ["1000000", "1e+06"]
] as const) test(`numeric scalar skips the document: ${source}`, async () => {
  const budget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => { await setImmediate(); });
  const query = await parseQuery(source, budget);
  const root = parseXml('<r><a id="item">3</a></r>');
  for (const key of ["content", "attributes", "namespaces", "prolog", "epilog"])
    Object.defineProperty(root, key, { get() { assert.fail(`numeric scalar read root.${key}`); } });
  assert.equal(await evaluateScalar(query, root, budget), expected);
});

for (const [source, expected] of [
  ["'text'", "text"],
  ["'2' + 1", "3"],
  ["1 = 1", "true"],
  ["1 and 0", "false"],
  ["number('2') + 1", "3"],
  ["position() + last()", "2"],
  ["string()", "3"],
  ["count(/r/a) + 1", "2"],
  ["/r/a + 1", "4"],
  ["count(/comment())", "2"]
] as const) test(`general scalar retains document indexing: ${source}`, async () => {
  const budget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => {});
  const query = await parseQuery(source, budget);
  const root = parseXml('<!--before--><r><a>3</a></r><!--after-->');
  const content = root.content;
  let reads = 0;
  Object.defineProperty(root, "content", { get() { reads++; return content; } });
  assert.equal(await evaluateScalar(query, root, budget), expected);
  assert.ok(reads > 0);
});

test("numeric scalars preserve the finite evaluation step boundary", async () => {
  const compileBudget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => {});
  const query = await parseQuery("1 + 1", compileBudget);
  for (const maxSteps of [1, 10, 11, 1000000]) {
    const budget = new XmlBudget(resolveXmlQueryLimits({ maxSteps }), new AbortController().signal, async () => {});
    const result = evaluateScalar(query, parseXml("<r><a>3</a></r>"), budget);
    if (maxSteps < 11) await assert.rejects(result, error => error instanceof XmlQueryLimitError && error.status === 5);
    else {
      assert.equal(await result, "2");
      if (maxSteps === 11) assert.throws(() => budget.tick(), XmlQueryLimitError);
    }
  }
});

test("numeric scalars honor pre-aborted signals with finite and unlimited work", async () => {
  const compileBudget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => {});
  const query = await parseQuery("1 + 1", compileBudget);
  const reason = new Error("cancel scalar");
  for (const maxSteps of [1, 1000000, Infinity]) {
    const budget = new XmlBudget(resolveXmlQueryLimits({ maxSteps }), AbortSignal.abort(reason), async () => {});
    await assert.rejects(evaluateScalar(query, parseXml("<r/>"), budget), error => error === reason);
  }
});

test("numeric scalars still yield and observe cancellation during arithmetic", async () => {
  const compileBudget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => {});
  const query = await parseQuery("1 + 1", compileBudget);
  const controller = new AbortController();
  const reason = new Error("cancel at checkpoint");
  let turns = 0;
  const budget = new XmlBudget(resolveXmlQueryLimits(), controller.signal, async () => {
    turns++;
    await setImmediate();
    controller.abort(reason);
  });
  budget.tick(16383);
  await assert.rejects(evaluateScalar(query, parseXml("<r/>"), budget), error => error === reason);
  assert.equal(turns, 1);
});
