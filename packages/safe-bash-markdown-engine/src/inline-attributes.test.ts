import assert from "node:assert/strict";
import test from "node:test";
import {parseCommonMarkBlocks, parseCommonMarkInlines} from "./index.js";
import type {AdapterContext} from "./types.js";
import type {Attr} from "./ast-types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {}, decodeEntity: String.fromCodePoint
};

test("inline code owns its attributes before the heading suffix", async () => {
  const document = await parseCommonMarkBlocks('# `code`{#code .python title="a } b"} {#heading}', context);
  const heading = document.blocks[0];
  assert.ok(heading?.kind === "heading");
  let attributes: Attr | undefined;
  const nodes = await parseCommonMarkInlines(heading.inline, document.definitions, context,
    {inline_code_attributes: true}, undefined, undefined, value => {attributes = value;});
  assert.deepEqual(nodes, [{t: "Code", c: [["code", ["python"], [["title", "a } b"]]], "code"]}]);
  assert.deepEqual(attributes, ["heading", [], []]);
});

for (const suffix of ["{.python}", "{invalid}", '{title="unclosed}', String.raw`\{.python}`]) {
  test(`disabled or malformed inline code attributes stay literal: ${suffix}`, async () => {
    for (const enabled of [false, true]) {
      if (enabled && suffix === "{.python}") continue;
      const document = await parseCommonMarkBlocks('`code`' + suffix, context);
      const paragraph = document.blocks[0];
      assert.ok(paragraph?.kind === "paragraph");
      const nodes = await parseCommonMarkInlines(paragraph.inline, document.definitions, context, {inline_code_attributes: enabled});
      assert.deepEqual(nodes[0], {t: "Code", c: [["", [], []], "code"]});
      assert.ok(nodes.length > 1);
    }
  });
}
