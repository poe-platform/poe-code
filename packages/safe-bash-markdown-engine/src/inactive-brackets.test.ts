import assert from "node:assert/strict";
import test from "node:test";
import {parseCommonMarkBlocks} from "./commonmark-blocks.js";
import {parseCommonMarkInlines} from "./commonmark-inlines.js";
import type {Inline} from "./ast-types.js";
import type {AdapterContext} from "./types.js";

const context: AdapterContext = {
  checkpoint() {}, charge() {}, bound() {}, async cooperate() {},
  decodeEntity: String.fromCodePoint,
};
const str = (c: string): Inline => ({t: "Str", c});
const link = (children: Inline[], url = "u"): Inline => ({t: "Link", c: [["", [], []], children, [url, ""]]});
const image = (children: Inline[]): Inline => ({t: "Image", c: [["", [], []], children, ["pic", ""]]});

for (const count of [128, 512]) {
  test(`inactive bracket suffixes use linear work for ${count} links`, async () => {
    const text = "[".repeat(count) + "[x](u)".repeat(count);
    let work = 0;
    const measured: AdapterContext = {
      ...context,
      checkpoint(units = 1) { work += units; },
      async cooperate(units = 1) { this.checkpoint(units); },
    };
    const nodes = await parseCommonMarkInlines({kind: "pendingInline", lines: [{text, start: {line: 1, column: 1}}]}, [], measured);
    assert.deepEqual(nodes, [str("[".repeat(count)), ...Array.from({length: count}, () => link([str("x")]))]);
    assert.ok(work <= text.length * 8, `${work} work units for ${text.length} characters`);
  });
}

// CommonMark link openers become inactive; image openers remain eligible.
for (const [source, expected] of [
  ["[[x](u)[y](v)](outer)", [str("["), link([str("x")]), link([str("y")], "v"), str("](outer)")]],
  ["[[x](u)[![y](pic)](v)](outer)", [str("["), link([str("x")]), link([image([str("y")])], "v"), str("](outer)")]],
  ["[![[x](u)[y](v)](pic)](outer)", [str("["), image([link([str("x")]), link([str("y")], "v")]), str("](outer)")]],
  ["[![x](pic)](u)", [link([image([str("x")])])]],
  ["![[[x](u)[y](v)](outer)](pic)", [image([str("["), link([str("x")]), link([str("y")], "v"), str("](outer)")])]],
  ["[[x][ref][ref][][ref]](outer)\n\n[ref]: u", [str("["), link([str("x")]), link([str("ref")]), link([str("ref")]), str("](outer)")]],
  ["[![[x][ref]][pic]](outer)\n\n[ref]: u\n[pic]: pic", [str("["), image([link([str("x")])]), str("](outer)")]],
  ["[<https://example.com>[x](u)](outer)", [str("["), link([str("https://example.com")], "https://example.com"), link([str("x")]), str("](outer)")]],
] satisfies [string, Inline[]][]) {
  test(`inactive brackets preserve ${JSON.stringify(source)}`, async () => {
    const document = await parseCommonMarkBlocks(source, context);
    assert.equal(document.blocks.length, 1);
    const paragraph = document.blocks[0];
    assert.ok(paragraph?.kind === "paragraph");
    assert.deepEqual(await parseCommonMarkInlines(paragraph.inline, document.definitions, context), expected);
  });
}

for (const mode of ["cancellation", "work limit"] as const) {
  test(`bracket parsing retains ${mode} checks`, async () => {
    const text = "[".repeat(128) + "[x](u)".repeat(128);
    const controller = new AbortController();
    const failure = new Error(mode);
    let work = 0;
    const bounded: AdapterContext = {
      ...context,
      checkpoint(units = 1) {
        work += units;
        if (work > text.length * 2) {
          if (mode === "work limit") throw failure;
          controller.abort(failure);
        }
        controller.signal.throwIfAborted();
      },
      async cooperate(units = 1) { this.checkpoint(units); },
    };
    await assert.rejects(
      parseCommonMarkInlines({kind: "pendingInline", lines: [{text, start: {line: 1, column: 1}}]}, [], bounded),
      error => error === failure,
    );
  });
}
