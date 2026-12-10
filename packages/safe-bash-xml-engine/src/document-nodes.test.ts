import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { evaluate, evaluateScalar, serialize } from "./evaluate.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { parseQuery } from "./query.js";
import { StoredXmlDocument } from "./stored-document.js";
import { StoredXPath } from "./stored-evaluate.js";

for (const storage of ["buffered", "stored"]) {
  for (const [xml, query, expected] of [
    ["<r/>", "count(//.)", "2"],
    [" \n<!--a-->\n<r/>\n<?b c?>\n", "count(//.)", "4"],
    [" \n<!--a-->\n<r/>\n<?b c?>\n", "/", '<?xml version="1.0" encoding="UTF-8"?>\n<!--a-->\n<r/>\n<?b c?>\n'],
    ["<!--before--><r/>", "count(//.)", "3"],
    ["<r/><?after done?>", "count(//.)", "3"],
    ["<!--before--><r/><?after done?>", "count(//.)", "4"],
    ["<r><!--inside--><?pi body?></r>", "count(//.)", "4"],
    ['<?xml version="1.0"?><!--a--><?b c?><r/><!--d--><?e f?>', "count(//.)", "6"],
    ["<!--a--><?b c?><r/><!--d--><?e f?>", "count(/node()/parent::node())", "1"],
    ["<!--a--><?b c?><r/><!--d--><?e f?>", "count(/descendant::node())", "5"],
    ["<!--a--><?b c?><r/><!--d--><?e f?>", "/node()", "<!--a--><?b c?><r/><!--d--><?e f?>"],
    ["<!--a--><?b c?><r/><!--d--><?e f?>", "/r", "<r/>"],
    ["<!--a--><r/><?b c?>", "/", '<?xml version="1.0" encoding="UTF-8"?>\n<!--a-->\n<r/>\n<?b c?>\n'],
    ["<!--a--><?b c?><r/><!--d--><?e f?>", "/r/preceding-sibling::node()[1]", "<?b c?>"],
    ["<!--a--><?b c?><r/><!--d--><?e f?>", "/r/following-sibling::node()[1]", "<!--d-->"],
  ] as const) test(`${storage} document nodes: ${xml} ${query}`, async () => {
    const signal = new AbortController().signal;
    const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
    const parsed = await parseQuery(query!, budget);
    const document = storage === "stored"
      ? await StoredXmlDocument.parse([xml!], { fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal }, budget, 1)
      : undefined;
    try {
      const xpath = document && new StoredXPath(document, budget);
      let actual = "";
      if (parsed.expression) actual = xpath ? await xpath.scalar(parsed) : await evaluateScalar(parsed, parseXml(xml!), budget);
      else {
        const nodes = xpath ? (await xpath.select(parsed)).nodes() : await evaluate(parsed, parseXml(xml!), budget);
        for await (const node of nodes) for await (const part of serialize(node, budget)) actual += part;
      }
      assert.equal(actual, expected);
    } finally { await document?.close(); }
  });
}
