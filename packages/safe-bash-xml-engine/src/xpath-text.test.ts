import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { evaluate, evaluateScalar, serialize } from "./evaluate.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { parseQuery } from "./query.js";
import { StoredXmlDocument } from "./stored-document.js";
import { StoredXPath } from "./stored-evaluate.js";

// XPath 1.0 section 5.7: character data is grouped into maximal, nonempty
// text nodes; CDATA boundaries do not create XPath nodes.
const cases = [
  ['<r>a<![CDATA[b]]>c</r>', 'count(/r/text())', '1'],
  ['<r>a<![CDATA[b]]>c</r>', 'string(/r/text())', 'abc'],
  ['<r>a<![CDATA[b]]>c</r>', 'count(/r[text()="abc"])', '1'],
  ['<r><![CDATA[]]><![CDATA[a&b]]><![CDATA[]]>c</r>', 'string(/r/text()[1])', 'a&bc'],
  ['<r><![CDATA[]]></r>', 'count(/r/node())', '0'],
  ['<r>abc</r>', 'string(/r/text())', 'abc'],
  ['<r>a<![CDATA[b]]><!--keep-->c<![CDATA[d]]><?go now?>e<n>f<![CDATA[g]]></n>h</r>', 'count(/r/text())', '4'],
  ['<r>a<![CDATA[b]]><!--keep-->c<![CDATA[d]]><?go now?>e<n>f<![CDATA[g]]></n>h</r>', 'count(//text())', '5'],
  ['<r>a<![CDATA[b]]><n/>c<![CDATA[d]]></r>', 'string(/r/text()[1]/following-sibling::text()[1])', 'cd'],
  ['<r>a<![CDATA[b]]><n/>c<![CDATA[d]]></r>', 'string(/r/text()[2]/preceding-sibling::text()[1])', 'ab'],
  ['<r>a<![CDATA[b]]><n/>c<![CDATA[d]]></r>', 'count(/r/text()[1]/following::text())', '1'],
  ['<r>a<![CDATA[b]]><n/>c<![CDATA[d]]></r>', 'count(/r/text()[2]/preceding::text())', '1'],
  ['<r>a<![CDATA[b]]><n>c<![CDATA[d]]></n>e</r>', 'string(/r)', 'abcde'],
] as const;

for (const mode of ['materialized', 'stored'] as const) {
  for (const [input, expression, expected] of cases) test(`${mode} logical text: ${input} ${expression}`, async () => {
    const signal = new AbortController().signal;
    const fs = createMemoryFuseFileSystem();
    const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
    const query = await parseQuery(expression, budget);
    if (mode === 'materialized') {
      const root = parseXml(input), original = structuredClone(root);
      assert.equal(await evaluateScalar(query, root, budget), expected);
      assert.deepEqual(root, original);
    } else {
      const document = await StoredXmlDocument.parse([...input], { fs, cwd: '/', env: {}, signal }, budget, 1);
      try { assert.equal(await new StoredXPath(document, budget).scalar(query), expected); }
      finally { await document.close(); }
      assert.deepEqual(await readFuseDirectory(fs, '/'), []);
    }
  });

  test(`${mode} selected logical text serializes once without altering element output`, async () => {
    const input = '<r>a<![CDATA[&b]]>c</r>';
    const signal = new AbortController().signal;
    const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
    const document = mode === 'stored' ? await StoredXmlDocument.parse([input],
      { fs: createMemoryFuseFileSystem(), cwd: '/', env: {}, signal }, budget, 1) : undefined;
    try {
      for (const [expression, expected] of [['/r/text()', 'a&amp;bc'], ['/r', input]]) {
        const query = await parseQuery(expression!, budget);
        const nodes = document ? (await new StoredXPath(document, budget).select(query)).nodes()
          : await evaluate(query, parseXml(input), budget);
        let output = '';
        for await (const node of nodes) for await (const part of serialize(node, budget)) output += part;
        assert.equal(output, expected);
      }
    } finally { await document?.close(); }
  });
}
