import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { evaluateScalar, type Node } from "./evaluate.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { evaluateExpression } from "./predicate.js";
import { parseQuery } from "./query.js";
import { StoredXmlDocument } from "./stored-document.js";
import { StoredXPath } from "./stored-evaluate.js";

const xml = "<r><a/><a/></r>";
for (const mode of ["tree", "stored"]) for (const [expression, expected] of [
  ['false() and count("bad")', 'false'],
  ['true() or count("bad")', 'true'],
  ['count(/r/a[false() and count("bad")])', '0'],
  ['count(/r/a[true() or count("bad")])', '2'],
  ['true() and count("bad")', undefined],
  ['false() or count("bad")', undefined],
  ['count(/r/a[true() and count("bad")])', undefined],
  ['count(/r/a[false() or count("bad")])', undefined],
  ['false() and count("bad") or true()', 'true'],
  ['true() or false() and count("bad")', 'true'],
  ['(true() or count("bad")) and false()', 'false'],
  ['false() or (true() and (true() or count("bad")))', 'true'],
  ['true() and (false() or count("bad"))', undefined],
  ['false() and count("bad") or count("bad")', undefined],
  ['count(/r/a[(position() = 1 or count("bad")) and false()])', undefined],
  ['count(/r/a[(position() = 1 and true()) or (true() or count("bad"))])', '2'],
  ['concat("before:", true() or count("bad"), ":after")', 'before:true:after'],
  ['not(false() and count("bad"))', 'true'],
  ['1 + (true() or count("bad")) * 2', '3'],
  ['0 and count("bad")', 'false'],
  ['number("NaN") and count("bad")', 'false'],
  ['"" and count("bad")', 'false'],
  ['string(/r) and count("bad")', 'false'],
  ['"nonempty" or count("bad")', 'true'],
  ['-1 or count("bad")', 'true'],
  ['/r/a or count("bad")', 'true'],
  ['/r/missing and count("bad")', 'false'],
  ['true() and /r/a', 'true'],
  ['false() or /r/missing', 'false'],
] as const) test(`${mode} boolean short-circuit: ${expression}`, async () => {
  const signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const query = await parseQuery(expression, budget);
  const fs = createMemoryFuseFileSystem();
  const document = mode === "stored" ? await StoredXmlDocument.parse([xml], {
    fs, cwd: "/", env: {}, signal,
  }, budget, 1) : undefined;
  try {
    const evaluate = () => document
      ? new StoredXPath(document, budget).scalar(query)
      : evaluateScalar(query, parseXml(xml), budget);
    if (expected === undefined) await assert.rejects(evaluate, /requires a node-set/);
    else assert.equal(await evaluate(), expected);
  } finally { await document?.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const expression of [
  'true() or count(', 'false() and unknown()', 'true() or count()',
  'false() and /r/a[', 'true() or /r/unknown-axis::a',
  'count(/r/a[true() or count()])',
]) test(`unused operand still requires valid syntax: ${expression}`, async () => {
  const budget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => {});
  await assert.rejects(parseQuery(expression, budget), /unsupported XPath/);
});

for (const [expression, expected, calls] of [
  ['false() and count(/r/a)', false, 0],
  ['true() or count(/r/a)', true, 0],
  ['true() and count(/r/a)', true, 1],
  ['false() or count(/r/a)', true, 1],
] as const) test(`selection is invoked and charged only when needed: ${expression}`, async t => {
  const signal = new AbortController().signal;
  const query = await parseQuery(expression, new XmlBudget(resolveXmlQueryLimits(), signal, async () => {}));
  const node: Node = { kind: "document", children: [] };
  const select = t.mock.fn(async () => [node]);
  const budget = new XmlBudget(resolveXmlQueryLimits({ maxSteps: 100 }), signal, async () => {});
  assert.equal(await evaluateExpression(query.expression!, node, 1, 1, budget, select), expected);
  assert.equal(select.mock.callCount(), calls);

  const charged = new XmlBudget(resolveXmlQueryLimits({ maxSteps: 100 }), signal, async () => {});
  const evaluate = () => evaluateExpression(query.expression!, node, 1, 1, charged, async () => {
    await charged.tick(1000);
    return [node];
  });
  if (calls) await assert.rejects(evaluate, /maxSteps/);
  else assert.equal(await evaluate(), expected);
});

for (const expression of ['/r/a or count("bad")', '/r/a and count("bad")'])
  test(`cancellation after the left selection preserves its reason: ${expression}`, async () => {
    const controller = new AbortController();
    const budget = new XmlBudget(resolveXmlQueryLimits(), controller.signal, async () => {});
    const query = await parseQuery(expression, budget);
    const node: Node = { kind: "document", children: [] };
    await assert.rejects(evaluateExpression(query.expression!, node, 1, 1, budget, async () => {
      controller.abort(false);
      return [node];
    }), error => error === false);
  });

test('deeply nested Boolean operands remain iterative', async () => {
  const budget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => {});
  const expression = 'false() or ('.repeat(12000) + 'true() or count("bad")' + ')'.repeat(12000);
  const query = await parseQuery(expression, budget);
  assert.equal(await evaluateExpression(query.expression!, { kind: "document", children: [] }, 1, 1, budget), true);
});
