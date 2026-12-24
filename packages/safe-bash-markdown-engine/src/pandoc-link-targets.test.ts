import assert from "node:assert/strict";
import test from "node:test";
import {parseCommonMarkBlocks, parseCommonMarkInlines} from "./index.js";
import type {AdapterContext} from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {}, decodeEntity: String.fromCodePoint,
};
for (const pandoc of [false, true]) {
  test(`CommonMark destinations retain Pandoc text only at its adapter boundary: ${pandoc}`, async () => {
    // Original Pandoc 3.15: the autolink target contains a literal backslash.
    const source = '<https://example.com?find=\\*> [link](<é space%20%5C>)';
    const document = await parseCommonMarkBlocks(source, context);
    const paragraph = document.blocks[0];
    assert.ok(paragraph?.kind === "paragraph");
    const nodes = await parseCommonMarkInlines(paragraph.inline, document.definitions, context, {pandoc_link_targets: pandoc});
    assert.deepEqual(nodes, [
      {t: "Link", c: [["", [], []], [{t: "Str", c: "https://example.com?find=\\*"}], [pandoc ? "https://example.com?find=\\*" : "https://example.com?find=%5C*", ""]]},
      {t: "Space"},
      {t: "Link", c: [["", [], []], [{t: "Str", c: "link"}], [pandoc ? "é space%20%5C" : "%C3%A9%20space%20%5C", ""]]},
    ]);
  });
}
