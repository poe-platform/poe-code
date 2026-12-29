import assert from "node:assert/strict";
import test from "node:test";
import {parseCommonMarkInlines} from "./commonmark-inlines.js";
import type {AdapterContext} from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {}, decodeEntity: String.fromCodePoint,
};
for (const pandoc_markdown of [false, true]) {
  test(`short closing backticks retain the reader's inline rules (${pandoc_markdown})`, async () => {
    const result = await parseCommonMarkInlines({kind: "pendingInline", lines: [
      {text: "```text", start: {line: 1, column: 1}},
      {text: "one", start: {line: 2, column: 1}},
      {text: "``", start: {line: 3, column: 1}}
    ]}, [], context, {pandoc_markdown});
    assert.deepEqual(result, pandoc_markdown ? [
      {t: "Str", c: "`"}, {t: "Code", c: [["", [], []], "text one"]}
    ] : [{t: "Str", c: "```text"}, {t: "SoftBreak"}, {t: "Str", c: "one"}, {t: "SoftBreak"}, {t: "Str", c: "``"}]);
  });
  test(`unclosed tildes fall back to enabled inline scripts (${pandoc_markdown})`, async () => {
    const result = await parseCommonMarkInlines({kind: "pendingInline", lines: [
      {text: "~~~text", start: {line: 1, column: 1}}
    ]}, [], context, {pandoc_markdown, subscript: pandoc_markdown});
    assert.deepEqual(result, pandoc_markdown ? [{t: "Subscript", c: []}, {t: "Str", c: "~text"}] : [{t: "Str", c: "~~~text"}]);
  });
}
