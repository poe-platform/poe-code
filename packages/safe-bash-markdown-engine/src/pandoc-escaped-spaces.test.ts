import assert from "node:assert/strict";
import test from "node:test";
import {parseCommonMarkInlines} from "./commonmark-inlines.js";
import type {AdapterContext} from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {}, decodeEntity: String.fromCodePoint,
};

// Recorded with Pandoc 3.15, including markdown-superscript-subscript.
for (const scripts of [false, true]) {
  for (const [text, expected] of [["a\\ b", "a\u00a0b"], ["a\\ \\ b", "a\u00a0\u00a0b"], ["雪\\ café", "雪\u00a0café"]] as const) {
    test(`Pandoc escaped spaces (${scripts}): ${text}`, async () => {
      assert.deepEqual(await parseCommonMarkInlines({kind: "pendingInline", lines: [
        {text, start: {line: 1, column: 1}},
      ]}, [], context, {pandoc_markdown: true, superscript: scripts, subscript: scripts}), [{t: "Str", c: expected}]);
    });
  }
}
