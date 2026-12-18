import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { evaluate, evaluateScalar, serialize } from "./evaluate.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { parseQuery } from "./query.js";
import { StoredXmlDocument } from "./stored-document.js";
import { StoredXPath } from "./stored-evaluate.js";

// XPath 1.0 node tests, FilterExpr continuation and XML Name tests.
const xml = '<?before top?><!--top--><root><item><child>A</child><!--inside--><?go yes?></item><item><child>B</child><?stop no?></item><é 属性="ok"><名>名</名></é><𐀀 á="yes"/></root><?after end?>';
for (const storage of ["buffered", "stored"]) for (const [query, expected] of [
  ['//comment()', '<!--top--><!--inside-->'],
  ['//processing-instruction()', '<?before top?><?go yes?><?stop no?><?after end?>'],
  ['//processing-instruction("go")', '<?go yes?>'],
  ["//processing-instruction('missing')", ''],
  ['//processing-instruction("")', ''],
  ['//item/comment()', '<!--inside-->'],
  ['//item[comment()]/child/text()', 'A'],
  ['//item[processing-instruction("go")]/child/text()', 'A'],
  ['count(//comment())', '2'],
  ['count(//processing-instruction ( "go" ))', '1'],
  ['/root/item = "A"', 'true'],
  ['/root/item != "A"', 'true'],
  ['/root/item + 1', 'NaN'],
  ['/root/item - 1', 'NaN'],
  ['/root/item and /root/é', 'true'],
  ['/root/missing or /root/é', 'true'],
  ['(//item)[1] = "A"', 'true'],
  ['(//item)[1] + 2', 'NaN'],
  ['count((//item) [1] / child)', '1'],
  ['(//item)[1]/child', '<child>A</child>'],
  ['(//item)[1]//text()', 'A'],
  ['(//item | //é)/child', '<child>A</child><child>B</child>'],
  ['(//item | //é)[last()]/名/text()', '名'],
  ['//é | (//item)[1]/child', '<child>A</child><é 属性="ok"><名>名</名></é>'],
  ['(//item)[1]/child | (//item)[2]/child', '<child>A</child><child>B</child>'],
  ['((//item)[2]/child | (//item)[1]/child)[1]/text()', 'A'],
  ['count((//item)[1]/child)', '1'],
  ['//item[(child)[1]="B"]/child/text()', 'B'],
  ['//é/@属性', ' 属性="ok"'],
  ['count(//é[名="名"][@属性="ok"])', '1'],
  ['//𐀀/@á', ' á="yes"'],
  ['//item[1]/child/text()', 'A'],
] as const) test(`${storage} XPath grammar: ${query}`, async () => {
  const signal = new AbortController().signal;
  const fs = createMemoryFuseFileSystem();
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const parsed = await parseQuery(query, budget);
  const document = storage === "stored"
    ? await StoredXmlDocument.parse([xml], { fs, cwd: "/", env: {}, signal }, budget, 1)
    : undefined;
  try {
    const xpath = document && new StoredXPath(document, budget);
    let actual = "";
    if (parsed.expression) actual = xpath ? await xpath.scalar(parsed) : await evaluateScalar(parsed, parseXml(xml), budget);
    else {
      const nodes = xpath ? (await xpath.select(parsed)).nodes() : await evaluate(parsed, parseXml(xml), budget);
      for await (const node of nodes) for await (const part of serialize(node, budget)) actual += part;
    }
    assert.equal(actual, expected);
  } finally { await document?.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const source of ['//comment("x")', '//processing-instruction(1)', '//processing-instruction("go", "stop")',
  '(//item)/', '(//item) |', '//item/(child)', '//́bad', '//a\uD800', '//é:1']) {
  test(`reject malformed XPath: ${source}`, async () => {
    const budget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => {});
    await assert.rejects(parseQuery(source, budget), /unsupported XPath/);
  });
}

for (const limits of [{ maxResults: 1 }, { maxSteps: 10 }]) test(`grouped paths respect ${JSON.stringify(limits)}`, async () => {
  const budget = new XmlBudget(resolveXmlQueryLimits(limits), new AbortController().signal, async () => {});
  await assert.rejects(async () => evaluate(await parseQuery('(//item)/child', budget), parseXml(xml), budget), /limit exceeded/);
});
