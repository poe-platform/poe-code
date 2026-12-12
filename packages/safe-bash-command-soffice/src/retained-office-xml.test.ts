import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXml, type XmlLexicalToken } from "@poe-code/office-xml";
import { toByteSource } from "safe-bash-contracts";
import { OfficeXml } from "./retained-office-xml.js";

it("replays retained tokens across storage eviction without scalar index traversal", async context => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal}, 1);
  const xml = await openRetainedXml(toByteSource('<w:styles xmlns:w="urn:word">' +
    '<w:style w:styleId="Unused"><w:name w:val="Unused"/><w:rPr><w:b/></w:rPr></w:style>'.repeat(100) + '</w:styles>'),
  {signal: controller.signal, workingStorage: {fs, directory: "/"}});
  try {
    const expected: XmlLexicalToken[] = [];
    for await (const token of xml.tokens()) expected.push(token);
    const indexed = new OfficeXml(xml, storage, controller.signal);
    await indexed.retain();
    assert.equal(indexed.count, expected.length);
    const get = context.mock.method(IntegerTable.prototype, "get");
    for (const reverse of [false, true]) for (let offset = 0; offset < expected.length; offset++) {
      const at = reverse ? expected.length - offset - 1 : offset;
      const token = expected[at]!;
      assert.deepEqual(await indexed.token(at), {kind: token.kind, range: token.range, empty: !!token.empty, preserveSpace: false});
    }
    assert.ok(get.mock.callCount() <= expected.length * 2, "replay must not decode each token through four scalar lookups");
    controller.abort();
    await assert.rejects(indexed.token(0), {name: "AbortError"});
  } finally {
    await xml.close();
    await storage.close();
    await fs.destroy();
  }
});

it("preserves permissive element selection and full-width token ranges", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const xml = await openRetainedXml(toByteSource('<w:style id="a"><w:style/><w:style id="b">text</w:style></w:style><w:style id="c"/>'),
    {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const elements = [];
    for await (const element of indexed.elements(0, indexed.count, ["style"], true)) {
      const id = await indexed.attribute(element, "id");
      let value = "";
      for await (const bytes of xml.read(id!)) value += new TextDecoder().decode(bytes);
      elements.push(value);
    }
    assert.deepEqual(elements, ["a", "c"]);
    const token: XmlLexicalToken = {kind: "text", range: {start: 2 ** 40 + 1, length: 2 ** 35 + 3}};
    const at = indexed.count;
    await indexed.retain((async function* () { yield token; })());
    assert.deepEqual(await indexed.token(at), {...token, empty: false, preserveSpace: false});
  } finally {
    await xml.close();
    await storage.close();
    await fs.destroy();
  }
});
