import assert from "node:assert/strict";
import test from "node:test";
import {parseCommonMarkBlocks} from "./commonmark-blocks.js";
import type {AdapterContext} from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {}, decodeEntity: String.fromCodePoint,
};

test("Pandoc markdown parses incomplete fences as ordinary blocks", async () => {
  const document = await parseCommonMarkBlocks("before\n```text\n*emphasis*\n\n# heading\n", context, undefined, {pandoc_markdown: true});
  assert.deepEqual(document.blocks.map(block => block.kind), ["paragraph", "heading"]);
  const paragraph = document.blocks[0];
  assert.ok(paragraph?.kind === "paragraph");
  assert.deepEqual(paragraph.inline.lines.map(line => line.text), ["before", "```text", "*emphasis*"]);
});

for (const prefix of ["> ", "- "]) test(`closing fences must remain in the ${prefix} container`, async () => {
  const continuation = prefix === "- " ? "  " : prefix;
  for (const closed of [false, true]) {
    const document = await parseCommonMarkBlocks(`${prefix}\`\`\`text\n${continuation}one\n${closed ? continuation : "\n"}\`\`\`\n`, context, undefined, {pandoc_markdown: true});
    const container = document.blocks[0];
    const blocks = container?.kind === "quote" ? container.blocks : container?.kind === "list" ? container.items[0]!.blocks : [];
    assert.equal(blocks[0]?.kind, closed ? "code" : "paragraph");
  }
});

test("fence lookahead remains cancellable while scanning a long line", async () => {
  const reason = new Error("cancelled");
  let yields = 0;
  await assert.rejects(parseCommonMarkBlocks("```\n" + "a".repeat(4096), {
    ...context, async cooperate() {if (++yields === 3) throw reason;}
  }, undefined, {pandoc_markdown: true}), error => error === reason);
});
