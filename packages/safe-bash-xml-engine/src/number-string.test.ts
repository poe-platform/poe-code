import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { evaluateScalar } from "./evaluate.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { parseQuery } from "./query.js";
import { StoredXmlDocument } from "./stored-document.js";
import { StoredXPath } from "./stored-evaluate.js";

// XPath 1.0 section 4.2: string(number) uses decimal notation, with enough
// digits to distinguish the value; zero (including negative zero) is "0".
for (const [expression, expected] of [
  ["string(1000000000000000000000)", "1000000000000000000000"],
  ["string(0.0000001)", "0.0000001"],
  ["string(-1234567890123456700000)", "-1234567890123456800000"],
  ["string(-0.00000012345678901234567)", "-0.00000012345678901234566"],
  ["string(100000000000000000000)", "100000000000000000000"],
  ["string(0.000001)", "0.000001"],
  ["string(1.23456789)", "1.23456789"],
  ["string(-0)", "0"],
  ["string(0 div 0)", "NaN"],
  ["string(1 div 0)", "Infinity"],
  ["string(-1 div 0)", "-Infinity"],
  ["string(number('5e-324'))", "0." + "0".repeat(323) + "5"],
  ["string(number('1.7976931348623157e308'))", "17976931348623157" + "0".repeat(292)],
  ['concat(1000000000000000000000, ":", 0.0000001)', "1000000000000000000000:0.0000001"],
  ['contains(0.0000001, "e")', "false"],
  ['count(/r[string(1000000000000000000000) = "1000000000000000000000"])', "1"],
  ["1000000000000000000000", "1e+21"],
  ["0.0000001", "1e-07"],
] as const) test(`XPath numeric string conversion: ${expression}`, async () => {
  const budget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => {});
  assert.equal(await evaluateScalar(await parseQuery(expression, budget), parseXml("<r/>"), budget), expected);
});

test("stored XPath uses decimal strings and releases its backing store", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const document = await StoredXmlDocument.parse(["<r/>"], { fs, cwd: "/", env: {}, signal }, budget, 1);
  try {
    const query = await parseQuery('concat(string(1000000000000000000000), ":", 0.0000001)', budget);
    assert.equal(await new StoredXPath(document, budget).scalar(query), "1000000000000000000000:0.0000001");
  } finally { await document.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("decimal expansion is charged to the XPath output limit", async () => {
  const budget = new XmlBudget(resolveXmlQueryLimits({ maxOutputBytes: 21 }), new AbortController().signal, async () => {});
  const query = await parseQuery('concat(1000000000000000000000, "")', budget);
  await assert.rejects(evaluateScalar(query, parseXml("<r/>"), budget), /maxOutputBytes limit exceeded/);
});
