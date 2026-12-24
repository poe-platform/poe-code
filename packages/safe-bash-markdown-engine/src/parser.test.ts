import assert from "node:assert/strict";
import test from "node:test";
import { parseCommonMarkBlocks } from "./commonmark-blocks.js";
import { parseCommonMarkInlines } from "./commonmark-inlines.js";
import type { AdapterContext } from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {},
  decodeEntity: String.fromCodePoint
};
test("Pandoc normalizes entity whitespace without changing standalone CommonMark", async () => {
  for (const [text, literal, expected] of [
    ["foo&#10;&#10;bar", "foo\n\nbar", [{t: "Str", c: "foo"}, {t: "SoftBreak"}, {t: "Str", c: "bar"}]],
    ["&#9;foo", "\tfoo", [{t: "Space"}, {t: "Str", c: "foo"}]]
  ] as const) {
    const input = {kind: "pendingInline" as const, lines: [{text, start: {line: 1, column: 1}}]};
    assert.deepEqual(await parseCommonMarkInlines(input, [], context), [{t: "Str", c: literal}]);
    // Recorded Pandoc 3.15 ASTs, excluding its API version.
    assert.deepEqual(await parseCommonMarkInlines(input, [], context, {pandoc_whitespace: true}), expected);
  }
});
test("GFM body rows need no pipe and stop at blank lines or block starts", async () => {
  // GFM §4.10, example 202: a bare line is a short row until a blank line.
  for (const body of ["x", "x | y", "x\\|y"]) {
    const doc = await parseCommonMarkBlocks(`a|b\n-|-\n${body}\n\nnext`, context, "input", {pipe_tables: true});
    assert.deepEqual(doc.blocks.map(block => block.kind), ["table", "paragraph"]);
    assert.equal(doc.blocks[0]?.kind, "table");
    if (doc.blocks[0]?.kind !== "table") throw new Error("Expected table");
    assert.deepEqual(doc.blocks[0].rows, [body === "x | y" ? ["x", "y"] : [body === "x" ? "x" : "x|y"]]);
    assert.equal(doc.blocks[0].source.end.line, 3);
  }
  for (const [suffix, kind] of [["> quote", "quote"], ["# heading", "heading"], ["- item", "list"]]) {
    const doc = await parseCommonMarkBlocks(`a|b\n-|-\nx\n${suffix}`, context, "input", {pipe_tables: true});
    assert.deepEqual(doc.blocks.map(block => block.kind), ["table", kind]);
  }
});
test("Pandoc pipe tables keep bare lines outside the table", async () => {
  const doc = await parseCommonMarkBlocks("a|b\n-|-\nx\n", context, "input", {pipe_tables: true, pandoc_pipe_tables: true});
  assert.deepEqual(doc.blocks.map(block => block.kind), ["table", "paragraph"]);
});
test("shared parser keeps fenced headings inert and recognizes setext inside containers", async () => {
  const doc = await parseCommonMarkBlocks("```\n# inert\n```\n\n> Title\n> =====\n\n- ## Nested\n", context);
  assert.deepEqual(doc.blocks.map(b => b.kind), ["code", "quote", "list"]);
  assert.equal(doc.blocks[1]?.kind === "quote" && doc.blocks[1].blocks[0]?.kind, "heading");
  assert.equal(doc.blocks[2]?.kind === "list" && doc.blocks[2].items[0]?.blocks[0]?.kind, "heading");
});
test("shared inline parser decodes named references and emphasis structurally", async () => {
  const nodes = await parseCommonMarkInlines({ kind: "pendingInline", lines: [{ text: "**A &copy;**", start: { line: 1, column: 1 } }] }, [], context);
  assert.deepEqual(nodes, [{ t: "Strong", c: [{ t: "Str", c: "A" }, { t: "Space" }, { t: "Str", c: "©" }] }]);
});
test("empty smart quotes remain text without claiming following siblings", async () => {
  const nodes = await parseCommonMarkInlines({kind: "pendingInline", lines: [{text: "'' \"\" tail", start: {line: 1, column: 1}}]}, [], context, {smart: true});
  assert.deepEqual(nodes, [{t: "Str", c: "’’"}, {t: "Space"}, {t: "Str", c: "“”"}, {t: "Space"}, {t: "Str", c: "tail"}]);
});
test("smart quotes cannot consume unresolved emphasis or strikeout openers", async () => {
  for (const [marker, kind] of [["*", "Emph"], ["**", "Strong"], ["_", "Emph"], ["__", "Strong"], ["~~", "Strikeout"]] as const) {
    const parse = (text: string) => parseCommonMarkInlines({kind: "pendingInline", lines: [{text, start: {line: 1, column: 1}}]}, [], context, {smart: true, strikeout: true});
    assert.deepEqual(await parse(`"${marker}x"${marker}`), [{t: "Str", c: "“"}, {t: kind, c: [{t: "Str", c: "x”"}]}]);
    assert.deepEqual(await parse(`"${marker}x${marker}"`), [{t: "Quoted", c: ["DoubleQuote", [{t: kind, c: [{t: "Str", c: "x"}]}]]}]);
    assert.deepEqual(await parse(`"${marker}x"`), [{t: "Str", c: `“${marker}x”`}]);
  }
});
