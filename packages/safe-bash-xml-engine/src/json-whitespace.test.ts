import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { xmlToJson, storedXmlToJson } from "./json.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { StoredXmlDocument } from "./stored-document.js";

// Python xmltodict strips text after joining direct text and CDATA nodes.
const cases = [
  ["<r>\ufeffvalue\ufeff</r>", { r: "\ufeffvalue\ufeff" }],
  ["<r>\u0085value\u0085</r>", { r: "value" }],
  ["<r>\ufeff</r>", { r: "\ufeff" }],
  ["<r>\u0085</r>", { r: null }],
  ["<r>\u200bvalue\u200b</r>", { r: "\u200bvalue\u200b" }],
  ["<r> \t\n\u00a0\u2003value\u2003\u00a0\n\t </r>", { r: "value" }],
  ["<r>\u0085α\ufeffβ\u0085😀\u0085</r>", { r: "α\ufeffβ\u0085😀" }],
  ['<r a="\ufeffvalue\u0085">\u0085😀\u0085</r>', { r: { "@a": "\ufeffvalue\u0085", "#text": "😀" } }],
  ['<r a="x">\ufeff<x/>\ufeff</r>', { r: { "@a": "x", x: null, "#text": "\ufeff\ufeff" } }],
  ['<r a="x">\u0085<x/>\u0085</r>', { r: { "@a": "x", x: null } }],
  ["<r>\u0085<![CDATA[\ufeff😀]]><x/>\u0085tail<![CDATA[\u0085]]></r>", { r: { x: null, "#text": "\ufeff😀\u0085tail" } }],
  ["<r>\u0085" + "😀".repeat(3000) + "\ufeff\u0085</r>", { r: "😀".repeat(3000) + "\ufeff" }],
] as const;

for (const [index, [input, expected]] of cases.entries()) {
  test(`tree XML JSON uses Python whitespace, case ${index}`, async () => {
    const budget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => {});
    assert.equal(JSON.stringify(await xmlToJson(parseXml(input), budget)), JSON.stringify(expected));
  });
  for (const width of [1, 7, 65536]) test(`stored XML JSON uses Python whitespace, case ${index}, byte width ${width}`, async () => {
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
    const bytes = new TextEncoder().encode(input);
    function* chunks() {
      const decoder = new TextDecoder();
      for (let offset = 0; offset < bytes.length; offset += width) yield decoder.decode(bytes.subarray(offset, offset + width), { stream: true });
      yield decoder.decode();
    }
    const document = await StoredXmlDocument.parse(chunks(), { fs, cwd: "/", env: {}, signal }, budget, 1);
    try {
      let output = "";
      for await (const chunk of storedXmlToJson(document, budget)) output += new TextDecoder().decode(chunk);
      assert.equal(output, JSON.stringify(expected) + "\n");
    } finally { await document.close(); }
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}

test("tree XML JSON strips every Python whitespace character", async () => {
  const whitespace = "\u0009\u000a\u000b\u000c\u000d\u001c\u001d\u001e\u001f\u0020\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000";
  const root = parseXml("<r/>");
  const budget = new XmlBudget(resolveXmlQueryLimits(), new AbortController().signal, async () => {});
  assert.equal(JSON.stringify(await xmlToJson({ ...root, content: [{ kind: "text", text: whitespace + "value" + whitespace }] }, budget)), '{"r":"value"}');
});
