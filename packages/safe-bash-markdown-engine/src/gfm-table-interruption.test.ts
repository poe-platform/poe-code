import assert from "node:assert/strict";
import test from "node:test";
import { parseCommonMarkBlocks } from "./commonmark-blocks.js";
import type { AdapterContext } from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {},
  decodeEntity: String.fromCodePoint
};
const table = ["| a | b |", "| :--- | ---: |", "| x | y |"];

for (const prefix of ["", "> ", "- ", "> - "]) {
  for (const intro of [["intro"], ["intro", "continued\t "]]) {
    test(`GFM table interrupts ${JSON.stringify(prefix)} paragraph with ${intro.length} lines`, async () => {
      const continuation = prefix.replace("-", " ");
      const lines = [...intro, ...table].map((line, index) => (index ? continuation : prefix) + line);
      const { blocks } = await parseCommonMarkBlocks(lines.join("\n"), context, "input.md", { pipe_tables: true });
      let children = blocks;
      if (prefix.includes(">")) {
        assert.equal(children.length, 1);
        assert.ok(children[0]?.kind === "quote");
        children = children[0].blocks;
      }
      if (prefix.includes("-")) {
        assert.equal(children.length, 1);
        assert.ok(children[0]?.kind === "list");
        assert.equal(children[0].tight, true);
        children = children[0].items[0]!.blocks;
      }
      assert.deepEqual(children.map(block => block.kind), ["paragraph", "table"]);
      const [paragraph, parsedTable] = children;
      assert.ok(paragraph?.kind === "paragraph");
      assert.deepEqual(paragraph.inline.lines.map(line => line.text), intro);
      assert.deepEqual(paragraph.source, {
        source: "input.md", start: { line: 1, column: prefix.length + 1 },
        end: { line: intro.length, column: lines[intro.length - 1]!.length }
      });
      assert.ok(parsedTable?.kind === "table");
      assert.deepEqual(parsedTable.header, ["a", "b"]);
      assert.deepEqual(parsedTable.rows, [["x", "y"]]);
      assert.deepEqual(parsedTable.alignments, ["AlignLeft", "AlignRight"]);
      assert.deepEqual(parsedTable.source, {
        source: "input.md", start: { line: intro.length + 1, column: continuation.length + 1 },
        end: { line: lines.length, column: lines.at(-1)!.length }
      });
    });
  }
}

test("standalone and blank-separated GFM tables retain their source ranges", async () => {
  for (const prefix of ["", "intro\n\n"]) {
    const { blocks } = await parseCommonMarkBlocks(prefix + table.join("\n"), context, "input", { pipe_tables: true });
    assert.deepEqual(blocks.map(block => block.kind), prefix ? ["paragraph", "table"] : ["table"]);
    const parsedTable = blocks.at(-1);
    assert.ok(parsedTable?.kind === "table");
    assert.deepEqual(parsedTable.header, ["a", "b"]);
    assert.deepEqual(parsedTable.rows, [["x", "y"]]);
    assert.equal(parsedTable.source.start.line, prefix ? 3 : 1);
  }
});

test("malformed delimiters and disabled or Pandoc tables keep the paragraph intact", async () => {
  for (const [delimiter, extensions] of [
    ["| --- | invalid |", { pipe_tables: true }],
    ["| --- |", { pipe_tables: true }],
    [table[1], {}],
    [table[1], { pipe_tables: true, pandoc_pipe_tables: true }]
  ] as const) {
    const lines = ["intro", table[0]!, delimiter!, table[2]!];
    const { blocks } = await parseCommonMarkBlocks(lines.join("\n"), context, "input", extensions);
    assert.equal(blocks.length, 1);
    assert.ok(blocks[0]?.kind === "paragraph");
    assert.deepEqual(blocks[0].inline.lines.map(line => line.text), lines);
  }
});

test("splitting a table finalizes preceding reference definitions and accounts for the new block", async () => {
  let nodes = 0;
  const { blocks, definitions } = await parseCommonMarkBlocks(
    ["[link]: /target", "intro", ...table].join("\n"),
    { ...context, charge(resource, amount) { if (resource === "nodes") nodes += amount; } },
    "input", { pipe_tables: true }
  );
  assert.equal(nodes, 2);
  assert.equal(definitions[0]?.destination, "/target");
  assert.deepEqual(blocks.map(block => block.kind), ["paragraph", "table"]);
  assert.ok(blocks[0]?.kind === "paragraph");
  assert.deepEqual(blocks[0].inline.lines.map(line => line.text), ["intro"]);
  assert.deepEqual(blocks[0].source, {
    source: "input", start: { line: 2, column: 1 }, end: { line: 2, column: 5 }
  });
});
