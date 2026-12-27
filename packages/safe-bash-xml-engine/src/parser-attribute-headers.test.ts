import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { XmlAttributeRequest } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { XmlBudget, resolveXmlQueryLimits } from "./limits.js";
import { StoredParserAttributes } from "./parser-attributes.js";

for (const padding of [0, 16360]) test(`parser attribute headers use bounded contiguous IO at offset ${padding}`, async t => {
  const signal = new AbortController().signal;
  const storage = new PagedStorage({ fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal }, 1);
  const budget = new XmlBudget(resolveXmlQueryLimits(), signal, async () => {});
  const attributes = new StoredParserAttributes(storage, budget, async function* () {});
  const read = t.mock.method(storage, "read"), write = t.mock.method(storage, "write"), append = t.mock.method(storage, "append");
  try {
    storage.allocate(padding);
    let state = { reference: 0, first: 0, length: 0, size: 0 };
    const references: number[] = [];
    const names = ["first", "second", "é😀".repeat(1500)];
    for (const name of names) {
      read.mock.resetCalls(); write.mock.resetCalls(); append.mock.resetCalls();
      const request: Extract<XmlAttributeRequest, { attributeOperation: "append" }> = {
        attributeOperation: "append", state, attribute: { name, localName: name, prefix: "", value: name }
      };
      await attributes.execute(request);
      state = request.result!;
      assert.equal(append.mock.calls.some(call => call.arguments[0].length === 16), name.length > 4096, "short attribute metadata should include its header in one append");
      const headerReads = read.mock.calls.filter(call => call.arguments[0] >= state.reference && call.arguments[0] < state.reference + 32);
      assert.deepEqual(headerReads.map(call => call.arguments), [[state.reference + 8, 16]]);
      const headerWrites = write.mock.calls.filter(call => call.arguments[0] === state.reference + 8);
      assert.deepEqual(headerWrites.map(call => call.arguments[1].length), [16]);
    }
    let reference = state.first;
    for (const name of names) {
      references.push(reference); read.mock.resetCalls();
      const request: Extract<XmlAttributeRequest, { attributeOperation: "read" }> = {
        attributeOperation: "read", state, reference, values: true
      };
      await attributes.execute(request);
      assert.deepEqual(request.result, { name, localName: name, prefix: "", value: name, next: request.result!.next });
      const headerReads = read.mock.calls.filter(call => call.arguments[0] >= reference && call.arguments[0] < reference + 16);
      assert.deepEqual(headerReads.map(call => call.arguments), [[reference, 16]]);
      reference = request.result!.next;
    }
    assert.equal(reference, 0);
    assert.equal(new Set(references).size, names.length);
  } finally { await storage.close(); }
});
