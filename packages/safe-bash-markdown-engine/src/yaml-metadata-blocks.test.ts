import assert from "node:assert/strict";
import test from "node:test";
import {parseCommonMarkBlocks} from "./commonmark-blocks.js";
import type {AdapterContext} from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {}, decodeEntity: String.fromCodePoint
};
const yaml = "---\ntitle: Example\n---\n";

test("YAML metadata leaves body locations and references intact", async () => {
  const text = `Before\n\n${yaml}After\n\n[target]: /link\n`;
  const document = await parseCommonMarkBlocks(text, context, undefined, {}, async start => {
    assert.equal(start, 8);
    return start + yaml.length;
  });
  assert.deepEqual(document.blocks.map(block => [block.kind, block.source.start.line]), [["paragraph", 1], ["paragraph", 6]]);
  assert.equal(document.definitions[0]?.destination, "/link");
});

test("YAML metadata candidates exclude code, HTML, containers and setext underlines", async () => {
  for (const text of [`Body\n${yaml}`, `~~~\n\n${yaml}~~~\n`, `<script>\n\n${yaml}</script>\n`, `> ${yaml.replaceAll("\n", "\n> ")}`, `    ${yaml.replaceAll("\n", "\n    ")}`]) {
    let calls = 0;
    await parseCommonMarkBlocks(text, context, undefined, {}, async () => {calls++; return undefined;});
    assert.equal(calls, 0, text);
  }
});

test("rejected metadata candidates remain ordinary Markdown", async () => {
  assert.deepEqual(await parseCommonMarkBlocks(yaml, context, undefined, {}, async () => undefined), await parseCommonMarkBlocks(yaml, context));
});
