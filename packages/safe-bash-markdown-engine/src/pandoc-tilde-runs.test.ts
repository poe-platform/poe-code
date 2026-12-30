import assert from "node:assert/strict";
import test from "node:test";
import {parseCommonMarkBlocks} from "./commonmark-blocks.js";
import {parseCommonMarkInlines} from "./commonmark-inlines.js";
import type {Inline} from "./ast-types.js";
import type {AdapterContext} from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {}, decodeEntity: String.fromCodePoint,
};
const extensions = {pandoc_markdown: true, subscript: true, strikeout: true};
const emptySubscript: Inline = {t: "Subscript", c: []};
const strikeout: Inline = {t: "Strikeout", c: [{t: "Str", c: "alpha"}]};

// Recorded with Pandoc 3.15 -f markdown-smart (also -strikeout/-subscript) -t json.
for (const strikeout of [false, true]) {
  for (const subscript of [false, true]) {
    for (const [text, expected] of [
      ["~alpha~", [{t: "Subscript", c: [{t: "Str", c: "alpha"}]}]],
      ["~alpha~~", [{t: "Subscript", c: [{t: "Str", c: "alpha"}]}, {t: "Str", c: "~"}]],
      ["~alpha~~~", [{t: "Subscript", c: [{t: "Str", c: "alpha"}]}]],
      ["~alpha~~~~", [{t: "Subscript", c: [{t: "Str", c: "alpha"}]}, {t: "Str", c: "~"}]],
      ["~雪~~", [{t: "Subscript", c: [{t: "Str", c: "雪"}]}, {t: "Str", c: "~"}]],
      ["Status: ~H2O~~.", [{t: "Str", c: "Status:"}, {t: "Space"}, {t: "Subscript", c: [{t: "Str", c: "H2O"}]}, {t: "Str", c: "~."}]],
      ["**~雪~~**", [{t: "Strong", c: [{t: "Subscript", c: [{t: "Str", c: "雪"}]}, {t: "Str", c: "~"}]}]],
    ] satisfies [string, Inline[]][]) {
      test(`Pandoc subscript closing runs (${strikeout}, ${subscript}): ${text}`, async () => {
        const ext = {...extensions, strikeout, subscript};
        const document = await parseCommonMarkBlocks(text, context, "input.md", ext);
        const paragraph = document.blocks[0];
        assert.ok(paragraph?.kind === "paragraph");
        const disabled: Inline[] = text.startsWith("**") ? [{t: "Strong", c: [{t: "Str", c: text.slice(2, -2)}]}]
          : text.startsWith("Status:") ? [{t: "Str", c: "Status:"}, {t: "Space"}, {t: "Str", c: text.slice(8)}] : [{t: "Str", c: text}];
        assert.deepEqual(await parseCommonMarkInlines(paragraph.inline, document.definitions, context, ext), subscript ? expected : disabled);
      });
    }
  }
}

// Recorded with Pandoc 3.15 -f markdown-strikeout -t json.
for (const [text, suffix] of [["~~alpha~~", ""], ["~~~~alpha~~", ""], ["~~alpha~~~", "~"]] as const) {
  test(`Pandoc empty subscripts with strikeout disabled: ${text}`, async () => {
    const pending = {kind: "pendingInline" as const, lines: [{text, start: {line: 1, column: 1}}]};
    assert.deepEqual(await parseCommonMarkInlines(pending, [], context, {...extensions, strikeout: false}), [
      emptySubscript, {t: "Str", c: "alpha"}, emptySubscript, ...suffix ? [{t: "Str", c: suffix}] : [],
    ]);
    assert.deepEqual(await parseCommonMarkInlines(pending, [], context, {...extensions, strikeout: false, subscript: false}), [
      {t: "Str", c: text},
    ]);
  });
}

// Recorded with Pandoc 3.15 -f markdown-smart -t json.
for (const [text, expected] of [
  ["~~~~alpha~~", [emptySubscript, strikeout]],
  ["~~~~~~alpha~~", [emptySubscript, strikeout]],
  ["~~~~alpha~~~", [emptySubscript, strikeout, {t: "Str", c: "~"}]],
  ["~~~~alpha~~~~", [emptySubscript, strikeout, emptySubscript]],
  ["Status: ~~~~alpha~~.", [{t: "Str", c: "Status:"}, {t: "Space"}, emptySubscript, strikeout, {t: "Str", c: "."}]],
  ["~~alpha~~", [strikeout]],
  ["~alpha~", [{t: "Subscript", c: [{t: "Str", c: "alpha"}]}]],
  ["~~~text", [emptySubscript, {t: "Str", c: "~text"}]],
  ["~~~~alpha", [emptySubscript, {t: "Str", c: "alpha"}]],
  ["\\~\\~\\~\\~alpha\\~\\~", [{t: "Str", c: "~~~~alpha~~"}]],
] satisfies [string, Inline[]][]) {
  test(`Pandoc tilde runs: ${text}`, async () => {
    assert.deepEqual(await parseCommonMarkInlines({kind: "pendingInline", lines: [
      {text, start: {line: 1, column: 1}},
    ]}, [], context, extensions), expected);
  });
}

test("an incomplete four-tilde fence preserves strikeout in its paragraph fallback", async () => {
  const document = await parseCommonMarkBlocks("~~~~text\nalpha\n~~~", context, undefined, extensions);
  assert.equal(document.blocks.length, 1);
  const paragraph = document.blocks[0];
  assert.ok(paragraph?.kind === "paragraph");
  assert.deepEqual(await parseCommonMarkInlines(paragraph.inline, document.definitions, context, extensions), [
    emptySubscript,
    {t: "Strikeout", c: [{t: "Str", c: "text"}, {t: "SoftBreak"}, {t: "Str", c: "alpha"}]},
    {t: "Str", c: "~"},
  ]);
});

test("long tilde runs retain CommonMark and GFM behavior", async () => {
  for (const extensions of [{}, {strikeout: true}]) {
    assert.deepEqual(await parseCommonMarkInlines({kind: "pendingInline", lines: [
      {text: "~~~~alpha~~", start: {line: 1, column: 1}},
    ]}, [], context, extensions), [{t: "Str", c: "~~~~alpha~~"}]);
  }
});

for (const pandoc_markdown of [false, true]) {
  for (const [text, expected] of [
    ["~~alpha~~~", [strikeout, {t: "Str", c: "~"}]],
    ["~~~alpha~~~", [{t: "Str", c: "~"}, strikeout, {t: "Str", c: "~"}]],
    ["~~~~alpha~~", pandoc_markdown ? [{t: "Str", c: "~~"}, strikeout] : [{t: "Str", c: "~~~~alpha~~"}]],
    ["~~~~alpha~~~~", pandoc_markdown ? [{t: "Str", c: "~~"}, strikeout, {t: "Str", c: "~~"}] : [{t: "Strikeout", c: [strikeout]}]],
    ["~~~~~~alpha~~", [{t: "Str", c: "~~~~"}, strikeout]],
  ] satisfies [string, Inline[]][]) {
    test(`strikeout without subscript (${pandoc_markdown}): ${text}`, async () => {
      assert.deepEqual(await parseCommonMarkInlines({kind: "pendingInline", lines: [
        {text, start: {line: 1, column: 1}},
      ]}, [], context, {pandoc_markdown, strikeout: true}), expected);
    });
  }
}

test("long Pandoc tilde runs use linear work and retain cancellation and accounting", async () => {
  const pending = {kind: "pendingInline" as const, lines: [
    {text: "~".repeat(8192) + "alpha~~", start: {line: 1, column: 1}},
  ]};
  let work = 0;
  assert.deepEqual(await parseCommonMarkInlines(pending, [], {
    ...context, checkpoint(amount = 1) {work += amount;},
  }, extensions), [emptySubscript, strikeout]);
  assert.ok(work < pending.lines[0]!.text.length * 4);

  const reason = new Error("budget or cancellation");
  for (const limited of [
    {...context, checkpoint() {throw reason;}},
    {...context, charge() {throw reason;}},
    {...context, bound() {throw reason;}},
    {...context, async cooperate() {throw reason;}},
  ]) {
    await assert.rejects(parseCommonMarkInlines(pending, [], limited, extensions), error => error === reason);
  }
});
