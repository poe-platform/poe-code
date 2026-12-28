import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { evaluateScalar } from "./evaluate.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { parseQuery } from "./query.js";
import { StoredXmlDocument } from "./stored-document.js";
import { StoredXPath } from "./stored-evaluate.js";

// Rows are (empty,false), (empty,true), (nonempty,false), (nonempty,true).
const comparisons = [
  ["<", [false, true, false, false]],
  ["<=", [true, true, false, true]],
  [">", [false, false, true, false]],
  [">=", [true, false, true, true]],
  ["=", [true, false, false, true]],
  ["!=", [false, true, true, false]],
] as const;

for (const mode of ["tree", "stored"]) for (const content of [
  "", "<a>0</a>", "<a>word</a>", "<a>0</a><a>2</a><a>word</a>",
]) test(`${mode} node-set Boolean comparisons: ${content || "empty"}`, async () => {
  const xml = `<r>${content}</r>`;
  const signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const fs = createMemoryFuseFileSystem();
  const document = mode === "stored" ? await StoredXmlDocument.parse([xml], {
    fs, cwd: "/", env: {}, signal,
  }, budget, 1) : undefined;
  const root = parseXml(xml);
  try {
    for (const [operator, answers] of comparisons) for (const value of [false, true]) {
      for (const reversed of [false, true]) {
        const row = reversed ? (value ? 2 : 0) + (content ? 1 : 0)
          : (content ? 2 : 0) + (value ? 1 : 0);
        const comparison = reversed ? `${value}() ${operator} a` : `a ${operator} ${value}()`;
        for (const [expression, expected] of [
          [comparison.replace(/\ba\b/, "/r/a"), String(answers[row])],
          [`count(/r[${comparison}])`, answers[row] ? "1" : "0"],
        ]) {
          const query = await parseQuery(expression!, budget);
          assert.equal(document ? await new StoredXPath(document, budget).scalar(query)
            : await evaluateScalar(query, root, budget), expected, expression);
        }
      }
    }
  } finally { await document?.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const mode of ["tree", "stored"]) test(`${mode} preserves scalar and existential comparisons`, async () => {
  const xml = "<r><a>0</a><a>2</a><a>word</a></r>";
  const signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const fs = createMemoryFuseFileSystem();
  const document = mode === "stored" ? await StoredXmlDocument.parse([xml], {
    fs, cwd: "/", env: {}, signal,
  }, budget, 1) : undefined;
  try {
    for (const [expression, expected] of [
      ["0 > false()", "false"], ["2 > true()", "true"],
      ["true() < 2", "true"], ['"2" > true()', "true"],
      ["2 = true()", "true"], ["0 != false()", "false"],
      ["/r/a > 1", "true"], ["/r/a < 1", "true"],
      ['1 < /r/a', 'true'], ['1 > /r/a', 'true'],
      ['/r/a > "1"', 'true'], ['/r/a < "1"', 'true'],
      ['"1" < /r/a', 'true'], ['"1" > /r/a', 'true'],
      ['/r/a = "word"', 'true'], ['/r/a != "word"', 'true'],
      ['/r/a = 2', 'true'], ['/r/a != 2', 'true'],
      ['/r/missing <= 0', 'false'], ['/r/missing <= "0"', 'false'],
      ['count(/r/a[. > false()])', '3'],
      ['count(/r/a[true() <= .])', '3'],
    ]) {
      const query = await parseQuery(expression!, budget);
      assert.equal(document ? await new StoredXPath(document, budget).scalar(query)
        : await evaluateScalar(query, parseXml(xml), budget), expected, expression);
    }
  } finally { await document?.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
