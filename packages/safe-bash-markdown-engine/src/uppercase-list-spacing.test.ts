import assert from "node:assert/strict";
import test from "node:test";
import {parseCommonMarkBlocks} from "./commonmark-blocks.js";
import type {AdapterContext} from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {}, decodeEntity: String.fromCodePoint,
};

// Prose/list classifications recorded with Pandoc 3.15.
for (const label of ["A", "B", "I", "V", "X", "II", "IV", "a", "i", "1"]) {
  test(`preserves ${label} period marker spacing`, async () => {
    for (const gap of [" ", "  ", "\t"]) {
      const {blocks} = await parseCommonMarkBlocks(`${label}.${gap}First\n`, context, undefined, {fancy_lists: true});
      const prose = gap === " " && ["A", "B", "I", "V", "X"].includes(label);
      assert.equal(blocks[0]?.kind, prose ? "paragraph" : "list");
    }
  });
}
