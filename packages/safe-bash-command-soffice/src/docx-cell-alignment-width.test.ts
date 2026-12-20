import assert from "node:assert/strict";
import {it} from "node:test";
import {DocxCellLines} from "./docx-cell-lines.js";
import {docxRunWidth} from "./docx-run-size.js";

function layout(parts: {text: string; color?: string}[], maximum = 200) {
  const lines = new DocxCellLines(maximum), spans = [];
  let start = 0;
  for (const part of parts) {
    const style = {start, length: part.text.length, color: part.color};
    for (const character of part.text) spans.push(...lines.add(character, 1,
      docxRunWidth(character, 12, false, false, "Arial"), 12, false, false, "Arial",
      undefined, undefined, 0, 0, undefined, undefined, 0, 0, style));
    start += part.text.length;
  }
  spans.push(lines.finish());
  const text = parts.map(part => part.text).join("");
  return spans.map(span => ({text: text.slice(span.start, span.end), width: span.width, alignment: Math.round(span.alignmentWidth * 20)}));
}

it("rounds layout portions without changing fit advances or inventing XML boundaries", () => {
  // Arial's hmtx digit advance is 1139/2048 * 12pt. Two digits in one
  // portion occupy 267 twips; two real style portions occupy 133 + 133.
  const whole = layout([{text: "11"}]);
  const split = layout([{text: "1"}, {text: "1"}]);
  const styled = layout([{text: "1", color: "FF0000"}, {text: "1", color: "0000FF"}]);
  assert.deepEqual(split, whole);
  assert.equal(whole[0]!.width, 13.344);
  assert.equal(styled[0]!.width, whole[0]!.width);
  assert.equal(whole[0]!.alignment, 267);
  assert.equal(styled[0]!.alignment, 266);
});

it("restarts alignment measurement on carried words, hard wraps and explicit breaks", () => {
  assert.deepEqual(layout([{text: "Cell Cell\n11"}], 22).map(line => [line.text, line.alignment]),
    [["Cell", 413], ["Cell", 413], ["11", 267]]);
  assert.deepEqual(layout([{text: "111"}], 13.344).map(line => [line.text, line.width, line.alignment]),
    [["11", 13.344, 267], ["1", 6.672, 133]]);
  const parts = [{text: "A 1", color: "FF0000"}, {text: "1", color: "0000FF"}];
  const carried = layout(parts, 15);
  assert.deepEqual(carried.map(line => line.text), ["A", "11"]);
  assert.equal(carried[1]!.alignment, layout([{text: "1", color: "FF0000"}, {text: "1", color: "0000FF"}])[0]!.alignment);
});
