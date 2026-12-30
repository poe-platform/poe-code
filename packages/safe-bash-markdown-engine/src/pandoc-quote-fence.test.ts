import assert from "node:assert/strict";
import test from "node:test";
import {parseCommonMarkBlocks} from "./commonmark-blocks.js";
import type {AdapterContext} from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {}, decodeEntity: String.fromCodePoint,
};
for (const pandoc of [false, true]) {
  test(`quoted EOF trims only the Pandoc fence ending: ${pandoc}`, async () => {
    // Recorded original Pandoc 3.15 literals; CommonMark retains its final LF.
    for (const [source, literal] of [
      ["> ```text\n> aaa\n", "aaa"],
      ["> ```text\n> aaa", "aaa"],
      ["> ```\n> aaa\n", "aaa"],
      ["> ```text\n> aaa\n>\n", "aaa\n"],
      ["> ```text\n> aaa\n>\n>\n", "aaa\n\n"],
    ] as const) {
      const document = await parseCommonMarkBlocks(source, context, undefined, {pandoc_code_blocks: pandoc});
      const quote = document.blocks[0];
      assert.ok(quote?.kind === "quote");
      const code = quote.blocks[0];
      assert.ok(code?.kind === "code");
      assert.equal(code.literal, literal + (pandoc ? "" : "\n"), source);
    }
  });
  test(`quote termination trims only the Pandoc fence ending: ${pandoc}`, async () => {
    // Original Pandoc 3.15, CommonMark 0.31.2 example 128.
    for (const blank of ["", ">\n>\n"]) {
      const document = await parseCommonMarkBlocks(`> \`\`\`\n> aaa\n${blank}\nbbb\n`, context, undefined, {pandoc_code_blocks: pandoc});
      const quote = document.blocks[0];
      assert.ok(quote?.kind === "quote");
      const code = quote.blocks[0];
      assert.ok(code?.kind === "code");
      assert.equal(code.literal, "aaa" + (blank ? "\n\n" : "") + (pandoc ? "" : "\n"));
      assert.equal(document.blocks[1]?.kind, "paragraph");
    }
  });
}
