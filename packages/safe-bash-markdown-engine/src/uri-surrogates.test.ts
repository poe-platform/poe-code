import assert from "node:assert/strict";
import test from "node:test";
import { parseCommonMarkBlocks, parseCommonMarkInlines } from "./index.js";
import type { AdapterContext } from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {},
  decodeEntity: String.fromCodePoint,
};

for (const [destination, expected] of [
  ["\ud800", "%EF%BF%BD"],
  ["\udfff", "%EF%BF%BD"],
  ["a\ud800b\udfff", "a%EF%BF%BDb%EF%BF%BD"],
  ["\udfff\ud800", "%EF%BF%BD%EF%BF%BD"],
  ["\ud800\ud800\udc00", "%EF%BF%BD%F0%90%80%80"],
  ["\ud800\udc00\udfff", "%F0%90%80%80%EF%BF%BD"],
  ["😀/é?q=%20#part", "%F0%9F%98%80/%C3%A9?q=%20#part"],
] as const) {
  test(`link destinations replace lone surrogates: ${JSON.stringify(destination)}`, async () => {
    const document = await parseCommonMarkBlocks(`[label](${destination} "title")`, context);
    const paragraph = document.blocks[0];
    assert.ok(paragraph?.kind === "paragraph");
    assert.deepEqual(await parseCommonMarkInlines(paragraph.inline, document.definitions, context), [
      { t: "Link", c: [["", [], []], [{ t: "Str", c: "label" }], [expected, "title"]] },
    ]);
  });
}

for (const [source, kind] of [
  ["![label](\ud800)", "Image"],
  ["[label][ref]\n\n[ref]: <\ud800>", "Link"],
  ["<https://example.com/\ud800>", "Link"],
] as const) {
  test(`URI replacement also applies to ${JSON.stringify(source)}`, async () => {
    const document = await parseCommonMarkBlocks(source, context);
    const paragraph = document.blocks[0];
    assert.ok(paragraph?.kind === "paragraph");
    const nodes = await parseCommonMarkInlines(paragraph.inline, document.definitions, context);
    assert.equal(nodes.length, 1);
    const node = nodes[0];
    assert.ok(node?.t === kind);
    assert.deepEqual(node.c[2], [source.startsWith("<") ? "https://example.com/%EF%BF%BD" : "%EF%BF%BD", ""]);
  });
}
