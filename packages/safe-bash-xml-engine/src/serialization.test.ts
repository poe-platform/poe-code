import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { serializeDocument } from "./document.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { StoredXmlDocument } from "./stored-document.js";

// Recorded libxml2 xmllint output; no native executable is used by tests.
for (const storage of ["buffered", "stored"]) for (const [pretty, expected] of [
  [0, '<r><a/><b c="1" d="2"/></r>\n'],
  [1, '<r>\n\t<a/>\n\t<b c="1" d="2"/>\n</r>\n'],
  [2, '<r\n\t><a\n\t/><b\n\t\t\tc="1"\n\t\t\td="2"\n\t/></r\n>\n'],
] as const) test(`${storage} pretty ${pretty} with custom indentation`, async () => {
  const xml = '<r><a/><b c="1" d="2"/></r>';
  const signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const stored = storage === "stored" ? await StoredXmlDocument.parse([xml],
    { fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal }, budget, 1) : undefined;
  try {
    let actual = "";
    for await (const part of serializeDocument(stored ?? parseXml(xml), "format", budget, pretty === 1,
      { indent: "\t", pretty })) actual += part;
    assert.equal(actual, '<?xml version="1.0"?>\n' + expected);
  } finally { await stored?.close(); }
});

// Processing-instruction output recorded from libxml2 2.13.8.
for (const storage of ["buffered", "stored"]) for (const [xml, expected, indent] of [
  ['<?p value?><r/>', '<?p\nvalue?>\n<r\n/>\n', '  '],
  ['<r/><?p value?>', '<r\n/>\n<?p\nvalue?>\n', '  '],
  ['<r><?p?></r>', '<r\n  ><?p\n  ?></r\n>\n', '  '],
  ['<r><child><?p value?></child></r>', '<r\n\t><child\n\t\t><?p\n\t\tvalue?></child\n\t></r\n>\n', '\t'],
  ['<r>before<?p value?>after</r>', '<r\n  >before<?p\n  value?>after</r\n>\n', '  '],
  ['<r xml:space="preserve"><?p value?></r>', '<r\n    xml:space="preserve"\n  ><?p\n  value?></r\n>\n', '  '],
] as const) test(`${storage} pretty 2 processing instruction in ${xml}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const stored = storage === "stored" ? await StoredXmlDocument.parse([...xml],
    { fs, cwd: "/", env: {}, signal }, budget, 1) : undefined;
  try {
    let actual = "";
    for await (const part of serializeDocument(stored ?? parseXml(xml), "format", budget, false,
      { indent, pretty: 2 })) actual += part;
    assert.equal(actual, '<?xml version="1.0"?>\n' + expected);
  } finally { await stored?.close(); await fs.destroy(); }
});

for (const storage of ["buffered", "stored"]) for (const [mode, pretty, expected] of [
  ["format", 0, '<?xml version="1.0"?>\n<?p value?>\n<r><?empty?></r>\n<?end data?>\n'],
  ["format", 1, '<?xml version="1.0"?>\n<?p value?>\n<r>\n  <?empty?>\n</r>\n<?end data?>\n'],
  ["c14n", 2, '<?p value?>\n<r><?empty?></r>\n<?end data?>'],
  ["c14n11", 2, '<?p value?>\n<r><?empty?></r>\n<?end data?>'],
  ["exc-c14n", 2, '<?p value?>\n<r><?empty?></r>\n<?end data?>'],
] as const) test(`${storage} ${mode} pretty ${pretty} preserves ordinary processing instructions`, async () => {
  const xml = '<?p value?><r><?empty?></r><?end data?>';
  const fs = createMemoryFuseFileSystem();
  const signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const stored = storage === "stored" ? await StoredXmlDocument.parse([xml],
    { fs, cwd: "/", env: {}, signal }, budget, 1) : undefined;
  try {
    let actual = "";
    for await (const part of serializeDocument(stored ?? parseXml(xml), mode, budget, pretty === 1,
      { pretty })) actual += part;
    assert.equal(actual, expected);
  } finally { await stored?.close(); await fs.destroy(); }
});

test("namespace cleanup preserves rebindings and reverse attribute links", async () => {
  const signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const document = await StoredXmlDocument.parse([
    '<r xmlns="urn:r" xmlns:p="urn:p"><a xmlns="urn:r" xmlns:p="urn:p" id="1"/><b xmlns:p="urn:q"/><c xmlns=""/></r>'
  ], { fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal }, budget, 1);
  try {
    await document.transform({ nsclean: true });
    let actual = "";
    for await (const part of serializeDocument(document, "format", budget, false)) actual += part;
    assert.equal(actual, '<?xml version="1.0"?>\n<r xmlns="urn:r" xmlns:p="urn:p"><a id="1"/><b xmlns:p="urn:q"/><c xmlns=""/></r>\n');
    for await (const child of document.children(document.root)) {
      const forward = [], reverse = [];
      for await (const ref of document.attributeReferences(child)) forward.push(ref);
      for await (const ref of document.attributeReferences(child, true)) reverse.push(ref);
      assert.deepEqual(reverse, forward.reverse());
    }
  } finally { await document.close(); }
});
