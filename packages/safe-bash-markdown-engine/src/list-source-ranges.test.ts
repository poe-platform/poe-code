import assert from "node:assert/strict";
import test from "node:test";
import { parseCommonMarkBlocks } from "./index.js";
import type { AdapterContext } from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {},
  decodeEntity: String.fromCodePoint,
};

for (const [source, end, nextKind] of [
  ["- a\n\nb\n", { line: 2, column: 1 }, "paragraph"],
  ["- a\n# b\n", { line: 1, column: 3 }, "heading"],
  ["- a\n***\n", { line: 1, column: 3 }, "thematicBreak"],
  ["- a\n+ b\n", { line: 1, column: 3 }, "list"],
  ["- a\n1. b\n", { line: 1, column: 3 }, "list"],
] as const) {
  test(`list range excludes following ${JSON.stringify(source)}`, async () => {
    const { blocks } = await parseCommonMarkBlocks(source, context, "input.md");
    assert.deepEqual(blocks.map(block => block.kind), ["list", nextKind]);
    assert.deepEqual(blocks[0]!.source, {
      source: "input.md", start: { line: 1, column: 1 }, end,
    });
    assert.ok(blocks[0]!.source.end.line < blocks[1]!.source.start.line);
  });
}

for (const source of ["- a\n  b\n", "- a\nb\n", "- a\n- b\n", "- a\n-\n"]) {
  test(`list range includes continuation ${JSON.stringify(source)}`, async () => {
    const { blocks } = await parseCommonMarkBlocks(source, context);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0]!.kind, "list");
    assert.deepEqual(blocks[0]!.source.end, { line: 2, column: source.split("\n")[1]!.length });
  });
}

test("nested list ends before an outer sibling while the outer list continues", async () => {
  const { blocks } = await parseCommonMarkBlocks("- a\n  - b\n- c\n", context);
  const outer = blocks[0];
  assert.equal(blocks.length, 1);
  assert.ok(outer?.kind === "list");
  assert.deepEqual(outer.source.end, { line: 3, column: 3 });
  const inner = outer.items[0]!.blocks[1];
  assert.ok(inner?.kind === "list");
  assert.deepEqual(inner.source.end, { line: 2, column: 5 });
  assert.equal(outer.items.length, 2);
});
