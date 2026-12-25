import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { parseXml } from "@poe-code/safe-fs/core";
import { xmlToJson, storedXmlToJson } from "./json.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { StoredXmlDocument } from "./stored-document.js";
import { IntegerTable } from "@poe-code/safe-fs/storage";

test("stored conversion batches traversal storage and JSON input chunks", async t => {
  const items = 40;
  const input = "<root>" + Array.from({ length: items }, (_, index) =>
    `<item><name>item ${index}</name><value>${index}</value></item>`).join("") + "</root>";
  const signal = new AbortController().signal, budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const document = await StoredXmlDocument.parse([input], { fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal }, budget, 1);
  const read = t.mock.method(document.storage, "read"), write = t.mock.method(document.storage, "write");
  try {
    const chunks: Uint8Array[] = [];
    for await (const bytes of storedXmlToJson(document, budget)) chunks.push(bytes);
    const actual = chunks.map(bytes => new TextDecoder().decode(bytes)).join("");
    assert.equal(actual, JSON.stringify(await xmlToJson(parseXml(input), budget)) + "\n");
    assert.ok(chunks.length <= Math.ceil(actual.length / 4095), `JSON chunks: ${chunks.length}`);
    assert.ok(read.mock.callCount() <= items * 90 + 100, `storage reads: ${read.mock.callCount()}`);
    assert.ok(write.mock.callCount() <= items * 20 + 100, `storage writes: ${write.mock.callCount()}`);
  } finally { await document.close(); }
});

for (const input of [
  '<r a="' + 'é😀&amp;&#x9;'.repeat(1000) + '"/>',
  '<r xmlns:p="urn:' + 'x'.repeat(8000) + '"/>',
  '<r>' + 'a'.repeat(4089) + '😀'.repeat(3000) + '</r>',
  '<r/>', '<r> \t\n </r>', '<r>  a<![CDATA[b]]> c  </r>',
  '<r a="1"><x>first</x><y/><x>second</x><z/><x a="last"/> tail </r>',
  '<r xmlns:p="urn:p"><p:x a="&quot;&amp;">é😀</p:x><p:x/><x>\u00a0 text \ufeff</x></r>',
  '<r><__proto__>a</__proto__><constructor>b</constructor><__proto__>c</__proto__></r>',
  '<!--before--><r><!--note--><?inside ok?><x/> text <![CDATA[ more ]]></r><?after ok?>',
  '<r>' + '<x>'.repeat(150) + 'text' + '</x>'.repeat(150) + '</r>',
]) test(`stored XML JSON conversion preserves ${input.slice(0, 70)}`, async () => {
  const signal = new AbortController().signal, budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const document = await StoredXmlDocument.parse([input], { fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal }, budget, 1);
  try {
    let actual = "";
    for await (const bytes of storedXmlToJson(document, budget)) { assert.ok(bytes.length <= 16384); await Promise.resolve(); actual += new TextDecoder().decode(bytes); }
    assert.equal(actual, JSON.stringify(await xmlToJson(parseXml(input), budget)) + "\n");
  } finally { await document.close(); }
});

for (const cancel of [false, true]) test(`XML JSON grouping spills beyond its bounded index cache (cancel=${cancel})`, async t => {
  const set = IntegerTable.prototype.set;
  t.mock.method(IntegerTable.prototype, "set", function (this: IntegerTable, ...args: Parameters<typeof set>) {
    Reflect.set(this, "maxEntries", 8); // Explicit small test budget forces table eviction.
    return set.apply(this, args);
  });
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("consumer stopped");

  let writes = 0, active = 0, closed = 0, opened = 0;
  const injected = {
    ...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const created = await fs.createAnonymous!(...args);
      opened++;
      return created;
    },
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {
      assert.ok(args[3].length <= 16384);
      assert.equal(++active, 1);
      try {
        await Promise.resolve();
        writes++;
        return await fs.write!(...args);
      } finally {
        active--;
      }
    },
    async release(...args: Parameters<typeof fs.release>) {
      closed++;
      await fs.release(...args);
    }
  };
  const budget = new XmlBudget(resolveXmlQueryLimits(), controller.signal, async () => {});
  const document = await StoredXmlDocument.parse((function* () {
    yield '<r>';
    for (let pass = 0; pass < 2; pass++) for (let index = 0; index < 150; index++) yield `<n${index}>${pass}</n${index}>`;
    yield '</r>';
  })(), { fs: injected, cwd: "/", env: {}, signal: controller.signal }, budget, 1);
  const before = writes;
  let actual = "";
  const consume = async () => {
    for await (const bytes of storedXmlToJson(document, budget)) {
      await Promise.resolve(); actual += new TextDecoder().decode(bytes);
      if (cancel) controller.abort(failure);
    }
  };
  try {
    if (cancel) await assert.rejects(consume, error => error === failure);
    else {
      await consume(); const value = JSON.parse(actual);
      assert.equal(Object.keys(value.r).length, 150);
      for (let index = 0; index < 150; index++) assert.deepEqual(value.r[`n${index}`], ['0', '1']);
    }
    assert.ok(writes > before + 10, "grouping state must reach injected storage");
  } finally { await document.close(); }
  assert.equal(active, 0); assert.ok(opened >= 1 && opened <= 3); assert.equal(closed, opened); assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});
