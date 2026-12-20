import assert from "node:assert/strict";
import {it} from "node:test";
import {DocxCellLines} from "./docx-cell-lines.js";
import {docxRunWidth} from "./docx-run-size.js";
import type {DocxDocumentField} from "./docx-body-fields.js";

function layout(parts: {text: string; field?: number}[], maximum: number) {
  const lines = new DocxCellLines(maximum), spans = [];
  let start = 0;
  for (const part of parts) {
    const documentField: DocxDocumentField | undefined = part.field === undefined ? undefined
      : {name: "sequence", id: part.field, fixed: false, sequence: "Figure"};
    const style = {start, length: part.text.length, documentField};
    for (const character of part.text) spans.push(...lines.add(character, 1, docxRunWidth(character, 12, false, false, "Arial"),
      12, false, false, "Arial", undefined, undefined, 0, 0, undefined, undefined, 0, 0, style));
    start += part.text.length;
  }
  spans.push(lines.finish());
  const text = parts.map(part => part.text).join("");
  return spans.map(span => ({text: text.slice(span.start, span.end), width: span.width}));
}

it("fits the recorded completed field width at a cell boundary", () => {
  // Recorded 12pt Arial: prefix 58.05pt, completed field 6.65pt. Painting
  // keeps the glyph width, but line fitting must use the completed portions.
  const parts = [{text: "Caption 1: "}, {text: "1", field: 1}];
  const fitted = layout(parts, 64.7);
  assert.equal(fitted.length, 1);
  assert.equal(fitted[0]!.text, "Caption 1: 1");
  assert.ok(Math.abs(fitted[0]!.width - 64.7) < 1e-9);
  const wrapped = layout(parts, 64.65);
  assert.deepEqual(wrapped.map(line => line.text), ["Caption 1:", "1"]);
  assert.ok(Math.abs(wrapped[1]!.width - 6.65) < 1e-9);
});

it("rounds a multi-digit field once and preserves separate adjacent fields", () => {
  // Two hmtx digit advances round to 13.35pt; separate one-digit fields
  // each occupy 6.65pt. This must not depend on PDF glyph rounding.
  assert.ok(Math.abs(layout([{text: "11", field: 1}], 20)[0]!.width - 13.35) < 1e-9);
  assert.ok(Math.abs(layout([{text: "1", field: 1}, {text: "1", field: 2}], 20)[0]!.width - 13.3) < 1e-9);
  assert.ok(Math.abs(layout([{text: "11"}], 20)[0]!.width - 13.344) < 1e-9);
});

it("measures the carried portion from its new line origin", () => {
  const wrapped = layout([{text: "A Caption 1: "}, {text: "1", field: 1}], 65);
  assert.deepEqual(wrapped.map(line => line.text), ["A Caption", "1: 1"]);
  // 1: + a space is 13.35pt, followed by the 6.65pt field.
  assert.ok(Math.abs(wrapped[1]!.width - 20) < 1e-9);
});
