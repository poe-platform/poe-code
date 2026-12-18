import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { evaluateScalar } from "./evaluate.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { parseQuery } from "./query.js";
import { StoredXmlDocument } from "./stored-document.js";
import { StoredXPath } from "./stored-evaluate.js";

const xml = '<r xmlns:p="urn:p"><item id="a"><n>A</n></item><item id="b"><n>B</n></item></r>';
// XPath 1.0 sections 2.2 and 5: attributes and namespaces precede the
// owner's children in document order, but those children are not their descendants.
for (const mode of ["tree", "stored"] as const) {
  for (const [query, expected] of [
    ['count(//item[1]/@id/following::n)', '2'],
    ['string(//item[1]/@id/following::n[1])', 'A'],
    ['string(//item[1]/@id/following::n[last()])', 'B'],
    ['count(//item[1]/namespace::p/following::n)', '2'],
    ['string(//item[1]/namespace::p/following::n[1])', 'A'],
    ['count(//item[2]/@id/following::n)', '1'],
    ['count(//item[1]/@id/following::node())', '5'],
    ['count(//item[1]/following::n)', '1'],
    ['count(//item[2]/@id/preceding::n)', '1'],
    ['count(//item[2]/namespace::p/preceding::n)', '1'],
    ['count(//item[1]/@id/following-sibling::node())', '0'],
    ['count(//item[1]/namespace::p/following-sibling::node())', '0'],
  ] as const) test(`following axis (${mode}): ${query}`, async () => {
    const signal = new AbortController().signal;
    const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
    const parsed = await parseQuery(query, budget);
    if (mode === "tree") {
      assert.equal(await evaluateScalar(parsed, parseXml(xml), budget), expected);
    } else {
      const document = await StoredXmlDocument.parse([xml], {
        fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal
      }, budget, 1);
      try {
        assert.equal(await new StoredXPath(document, budget).scalar(parsed), expected);
      } finally { await document.close(); }
    }
  });
}
