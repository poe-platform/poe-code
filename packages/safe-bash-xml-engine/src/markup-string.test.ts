import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { evaluateScalar } from "./evaluate.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { parseQuery } from "./query.js";
import { StoredXmlDocument } from "./stored-document.js";
import { StoredXPath } from "./stored-evaluate.js";

const cases = [
  ["<r><!--memo--></r>", "count(/r[.//. = \"memo\"])", "1"],
  ["<r><?pi body?></r>", "count(/r[.//. = \"body\"])", "1"],
  ["<r><!--mémo 🚲--></r>", "count(/r[.//. = \"mémo 🚲\"])", "1"],
  ["<r><?pi body  tail?></r>", "count(/r[.//. = \"body  tail\"])", "1"],
  ["<r>A<!--memo--><?pi body?>B</r>", "string(/r)", "AB"],
  ["<r><a>body</a></r>", "count(/r[.//. = \"body\"])", "1"],
  ["<r><!--mémo 🚲--></r>", "string((/r//.)[2])", "mémo 🚲"],
  ["<r><?pi body  tail ?></r>", "string((/r//.)[2])", "body  tail "],
  ["<r><!----></r>", "string((/r//.)[2])", ""],
  ["<r><?pi?></r>", "string((/r//.)[2])", ""],
  ["<r>A<!--memo--><?pi body?>B</r>", "string((//.)[1])", "AB"],
  ["<r><?pi body?></r>", "string((//.)[name()=\"pi\"])", "body"],
  ["<r><?pi   body  tail ?></r>", "string((/r//.)[2])", "body  tail "],
] as const;

for (const stored of [false, true]) for (const [xml, expression, expected] of cases) {
  test(`markup string value (stored=${stored}): ${xml} ${expression}`, async () => {
    const signal = new AbortController().signal;
    const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
    const document = stored ? await StoredXmlDocument.parse([xml], {
      fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal
    }, budget, 1) : undefined;
    try {
      const query = await parseQuery(expression, budget);
      const actual = document
        ? await new StoredXPath(document, budget, document.document).scalar(query)
        : await evaluateScalar(query, parseXml(xml), budget);
      assert.equal(actual, expected);
    } finally { await document?.close(); }
  });
}
