import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { StoredXmlDocument } from "./stored-document.js";
import { storedXmlToJson } from "./stored-json.js";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";

// Recorded xmltodict item_callback values used by kislyuk/yq 3.4.3.
for (const [input, expected] of [
  ['<r><item> one </item><item/></r>', ['" one "\n', 'null\n']],
  ['<r><item id="1"> text <name>one</name> </item></r>', ['{"@id":"1","name":["one"]}\n']],
  ['<r xmlns:n="urn:n"><n:item><n:name>one</n:name></n:item></r>', ['{"n:name":["one"]}\n']],
] as const) test(`stored XML items preserve callback mapping: ${input}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const actual: string[] = [];
  for await (const { document, reference } of StoredXmlDocument.parseItems([input], { fs, cwd: "/", env: {}, signal }, budget, 2)) {
    let value = "";
    for await (const bytes of storedXmlToJson(document, budget, ["name", "n:name"], reference)) value += new TextDecoder().decode(bytes);
    actual.push(value);
  }
  assert.deepEqual(actual, expected);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("stored XML force-list applies to root, children and mixed text", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const document = await StoredXmlDocument.parse(['<r><item>one</item> tail </r>'], { fs, cwd: "/", env: {}, signal }, budget);
  try {
    let output = "";
    for await (const bytes of storedXmlToJson(document, budget, ["r", "item", "#text"])) output += new TextDecoder().decode(bytes);
    assert.equal(output, '{"r":[{"item":["one"],"#text":["tail"]}]}\n');
  } finally { await document.close(); }
});

for (const stop of ["early", "limit"] as const) test(`stored XML items close the source and spill backing on ${stop}`, async t => {
  const allocate = PagedStorage.prototype.allocate;
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    Reflect.set(this, "maxPages", 1);
    return allocate.call(this, length);
  });
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  let opened = 0, released = 0, closed = false;
  const injected = { ...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) { opened++; return fs.createAnonymous!(...args); },
    async release(...args: Parameters<typeof fs.release>) { released++; return fs.release(...args); },
  };
  const budget = new XmlBudget(resolveXmlQueryLimits(stop === "limit" ? { maxNodes: 2 } : {}), signal, async () => {});
  const source = (async function* () {
    try {
      yield `<r><item>${"x".repeat(20000)}</item>`;
      assert.fail("must stop before requesting the document tail");
    } finally { closed = true; }
  })();
  const consume = async () => {
    for await (const { document, reference } of StoredXmlDocument.parseItems(source, { fs: injected, cwd: "/", env: {}, signal }, budget, 2)) {
      for await (const bytes of storedXmlToJson(document, budget, [], reference)) assert.ok(bytes.length < 16384);
      break;
    }
  };
  if (stop === "limit") await assert.rejects(consume, /limit exceeded/);
  else await consume();
  assert.equal(closed, true);
  if (stop === "early") assert.ok(opened > 0);
  assert.equal(released, opened);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
