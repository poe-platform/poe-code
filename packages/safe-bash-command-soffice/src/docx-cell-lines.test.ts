import assert from "node:assert/strict";
import {it} from "node:test";
import {DocxCellLines} from "./docx-cell-lines.js";

for (const word of ["אבג", "سلام", "ABC"])
it(`preserves premeasured advances and byte spans without run metadata: ${word}`, () => {
  // Shaping may emit fractional advances and zero-width cluster continuations.
  // They remain authoritative at spaces, explicit breaks and hard wraps.
  const encoder = new TextEncoder(), wordBytes = encoder.encode(word).length;
  for (const separator of [" ", "\n", ""]) {
    const lines = new DocxCellLines(10), spans = [];
    for (const character of word + separator + word) {
      const advance = character === word[0] ? 4.125 : character === word.at(-1) ? 5.875
        : character === " " ? 2 : 0;
      spans.push(...lines.add(character, encoder.encode(character).length, advance));
    }
    spans.push(lines.finish());
    assert.deepEqual(spans.map(({start, end, width}) => ({start, end, width})), [
      {start: 0, end: wordBytes, width: 10},
      {start: wordBytes + separator.length, end: 2 * wordBytes + separator.length, width: 10}
    ]);
    assert.ok(spans.every(span => Number.isNaN(span.alignmentWidth)), "no substituted Western alignment metrics");
  }
});

it("still rejects unshaped Unicode in Western run measurement", () => {
  for (const character of ["א", "س"]) {
    const lines = new DocxCellLines(100);
    assert.throws(() => [...lines.add(character, 2, 10, 10, false, false, undefined,
      undefined, undefined, 0, 0, undefined, undefined, 0, 0, {})], {code: "E_CAPABILITY"});
  }
});
