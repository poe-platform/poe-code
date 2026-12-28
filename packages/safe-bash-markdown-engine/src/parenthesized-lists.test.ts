import assert from "node:assert/strict";
import test from "node:test";
import {parseCommonMarkBlocks} from "./commonmark-blocks.js";
import type {AdapterContext} from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {}, decodeEntity: String.fromCodePoint,
};

for (const [first, second, style, start] of [
  ["a", "b", "LowerAlpha", 1], ["1", "2", undefined, 1],
  ["i", "ii", "LowerRoman", 1], ["A", "B", "UpperAlpha", 1],
  ["h", "i", "LowerAlpha", 8], ["H", "I", "UpperAlpha", 8],
  ["iv", "v", "LowerRoman", 4], ["IV", "V", "UpperRoman", 4],
] as const) {
  test(`parenthesized ${first} lists preserve numbering and separate items`, async () => {
    const input = `(${first}) First\n(${second}) Second\n`;
    const {blocks} = await parseCommonMarkBlocks(input, context, undefined, {fancy_lists: true});
    assert.equal(blocks.length, 1);
    const list = blocks[0];
    assert.ok(list?.kind === "list");
    assert.equal(list.marker, "(");
    assert.equal(list.style, style);
    assert.equal(list.start, start);
    assert.equal(list.items.length, 2);
    const disabled = await parseCommonMarkBlocks(input, context, undefined, {fancy_lists: false});
    assert.equal(disabled.blocks[0]?.kind, "paragraph");
  });
}

for (const marker of ["(a.", "(1.", "(iv.", "()", "((a))", "(a)b", "(iiii)", "(1234567890)", "(K)"]) {
  test(`rejects malformed parenthesized marker ${marker}`, async () => {
    const {blocks} = await parseCommonMarkBlocks(`${marker} text\n`, context, undefined, {fancy_lists: true});
    assert.equal(blocks[0]?.kind, "paragraph");
  });
}
