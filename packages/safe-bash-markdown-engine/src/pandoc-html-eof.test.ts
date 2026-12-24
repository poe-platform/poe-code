import assert from "node:assert/strict";
import test from "node:test";
import {parseCommonMarkBlocks} from "./commonmark-blocks.js";
import type {AdapterContext} from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {},
  decodeEntity: String.fromCodePoint
};

test("Pandoc HTML EOF normalization preserves normative literals and closed blocks", async () => {
  // Pandoc 3.15 RawBlock literal for CommonMark 0.31.2 example 173.
  const source = '<style\n  type="text/css">\n\nfoo\n';
  for (const [input, expected] of [
    [source, source + "\n"],
    [source.trimEnd(), source + "\n"],
    [source + "\n", source + "\n"],
    [source + '</style>\n', source + '</style>\n']
  ]) {
    const {blocks} = await parseCommonMarkBlocks(input!, context, undefined, {pandoc_html_blocks: true});
    assert.equal(blocks.length, 1);
    assert.ok(blocks[0]?.kind === "html");
    assert.equal(blocks[0].literal, expected);
  }
  const {blocks} = await parseCommonMarkBlocks(source, context);
  assert.ok(blocks[0]?.kind === "html");
  assert.equal(blocks[0].literal, source);
});

test("the synthetic EOF blank respects quotes and leaves code unchanged", async () => {
  for (const source of ["> <style>\n> a\n", "~~~\nx", "<div>\na\n"]) {
    const plain = await parseCommonMarkBlocks(source, context);
    const pandoc = await parseCommonMarkBlocks(source, context, undefined, {pandoc_html_blocks: true});
    assert.deepEqual(pandoc, plain);
  }
});
