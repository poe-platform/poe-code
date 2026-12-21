import assert from "node:assert/strict";
import {it} from "node:test";
import {DocxCellLines} from "./docx-cell-lines.js";
import type {DocxDocumentField} from "./docx-body-fields.js";
import {docxCharacterSpacing, docxRunWidth} from "./docx-run-size.js";

function layout(parts: {text: string; color?: string; characterSpacing?: number; autoKerning?: boolean; documentField?: DocxDocumentField}[], maximum = 200, size = 12, table = false) {
  const lines = new DocxCellLines(maximum, undefined, undefined, 0, undefined, table ? 36 : undefined), spans = [];
  let start = 0;
  for (const part of parts) {
    const style = {start, length: part.text.length, color: part.color, characterSpacing: part.characterSpacing, autoKerning: part.autoKerning, documentField: part.documentField};
    for (const character of part.text) spans.push(...lines.add(character, 1,
      docxRunWidth(character, size, false, false, "Arial"), size, false, false, "Arial",
      undefined, undefined, docxCharacterSpacing(part.characterSpacing, size), 0, undefined, undefined, 0, 0, style));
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

// Writer measures hmtx widths plus inter-glyph kern, then its final kern
// portion becomes -kern (negative spacing) or zero (positive spacing).
// These widths are in twips; painting remains in PDF font units.
for (const [characterSpacing, expected] of [[-40, 429], [-20, 447], [0, 507], [40, 667]] as const)
it(`measures terminal kern independently of paint: ${characterSpacing}`, () => {
  const whole = layout([{text: "HH HH", characterSpacing}], 200, 8);
  const split = layout([{text: "HH ", characterSpacing}, {text: "HH", characterSpacing}], 200, 8);
  assert.deepEqual(split, whole);
  assert.equal(whole[0]!.alignment, expected);
});

it("completes only the last condensed portion with a terminal kern", () => {
  const whole = layout([{text: "HH", characterSpacing: -40}], 200, 8);
  const styled = layout([{text: "H", color: "FF0000", characterSpacing: -40},
    {text: "H", color: "0000FF", characterSpacing: -40}], 200, 8);
  assert.equal(whole[0]!.alignment, 231);
  assert.equal(styled[0]!.alignment, 258);
  assert.equal(layout([{text: "H", characterSpacing: -40}], 200, 8)[0]!.alignment, 142);
  assert.equal(layout([{text: "H", characterSpacing: 40}], 200, 8)[0]!.alignment, 116);
});

for (const characterSpacing of [-40, 0, 40])
it(`restarts tracked layout after spaces, hard wraps and breaks: ${characterSpacing}`, () => {
  const standalone = layout([{text: "HH", characterSpacing}], 200, 8)[0]!;
  for (const text of ["HH HH", "HHHH", "HH\nHH"]) {
    const wrapped = layout([{text, characterSpacing}], standalone.width + 0.1, 8);
    assert.deepEqual(wrapped.map(line => [line.text, line.alignment]),
      [["HH", standalone.alignment], ["HH", standalone.alignment]]);
  }
  const styled = [{text: "HH H", color: "FF0000", characterSpacing}, {text: "H", color: "0000FF", characterSpacing}];
  const last = layout(styled, 16, 8).at(-1)!;
  const fresh = layout([{...styled[0]!, text: "H"}, styled[1]!], 200, 8)[0]!;
  assert.deepEqual([last.text, last.alignment], [fresh.text, fresh.alignment]);
});

it("uses font-height contraction limits and the final resolved style", () => {
  assert.equal(layout([{text: "HH HH", characterSpacing: -40}], 200, 12)[0]!.alignment, 640);
  assert.equal(layout([{text: "HH HH", characterSpacing: -40}], 200, 18)[0]!.alignment, 1020);
  assert.equal(layout([{text: "HH HH", characterSpacing: -200}], 200, 18)[0]!.alignment, 960);
  assert.equal(layout([{text: "HH HH", characterSpacing: 40}], 200, 12)[0]!.alignment, 920);
  for (const characterSpacing of [0, 40])
    assert.equal(layout([{text: "HH", characterSpacing: -40}, {text: "H", characterSpacing}], 200, 8)[0]!.alignment, 321);
  for (const [characterSpacing, expected] of [[0, 232], [40, 272]] as const)
    assert.equal(layout([{text: "H", color: "FF0000", characterSpacing}, {text: "H", color: "0000FF", characterSpacing}], 200, 8)[0]!.alignment, expected);
});

// Completed widths inferred independently from recorded WASM right origins:
// inclusive cell edge 379.35pt minus origin, converted to layout twips.
for (const [size, characterSpacing, expected] of [
  [8, -20, 486], [8, -40, 480], [12, -20, 741],
  [12, -40, 721], [18, -20, 1120], [18, -40, 1100]
] as const)
it(`completes negative hard-blank alignment portions at ${size}pt, ${characterSpacing}twips`, () => {
  const text = "HH\u00a0HH", whole = layout([{text, characterSpacing}], 200, size);
  assert.equal(whole[0]!.alignment, expected);
  assert.deepEqual(layout([...text].map(text => ({text, characterSpacing})), 200, size), whole);
  for (const separator of [" ", "\n"]) {
    const wrapped = layout([{text: text + separator + text, characterSpacing}], whole[0]!.width + 0.1, size);
    assert.deepEqual(wrapped.map(line => [line.text, line.alignment]), [[text, expected], [text, expected]]);
  }
});

// Completed widths from recorded WASM right origins, including the one-twip
// differences that disappear if only the whole line is rounded.
for (const [size, characterSpacing, expected] of [[8, 20, 586], [12, 40, 921], [18, 20, 1220]] as const)
it(`completes positive hard-blank alignment portions at ${size}pt, ${characterSpacing}twips`, () => {
  const text = "HH\u00a0HH", whole = layout([{text, characterSpacing}], 200, size);
  assert.equal(whole[0]!.alignment, expected);
  assert.deepEqual(layout([...text].map(text => ({text, characterSpacing})), 200, size), whole);
  for (const separator of [" ", "\n"]) {
    const wrapped = layout([{text: text + separator + text, characterSpacing}], whole[0]!.width + 0.1, size);
    assert.deepEqual(wrapped.map(line => [line.text, line.alignment]), [[text, expected], [text, expected]]);
  }
});

for (const [text, size, expected] of [
  ["HH\u00a0HH", 8, 506], ["HH\u00a0HH", 12, 761],
  ["\u00a0HH", 8, 275], ["HH\u00a0", 8, 275],
  ["H\u00a0\u00a0H", 8, 320]
] as const)
it(`measures zero-tracking hard-blank portions ${JSON.stringify(text)} at ${size}pt`, () => {
  // Independent hmtx portions rounded to twips: at 8pt HH=231, H=116,
  // NBSP=44; at 12pt HH=347 and NBSP=67. Ordinary spaces stay in text.
  const whole = layout([{text}], 200, size);
  assert.equal(whole[0]!.alignment, expected);
  assert.deepEqual(layout([...text].map(text => ({text})), 200, size), whole);
  for (const wrapped of [text + " " + text, text + "\n" + text]) {
    const lines = layout([{text: wrapped}], whole[0]!.width + 0.1, size);
    assert.deepEqual(lines.map(line => [line.text, line.alignment]), [[text, expected], [text, expected]]);
  }
});

for (const characterSpacing of [-40, 0, 40])
it(`keeps ordinary automatic-kerning layout independent of paint: ${characterSpacing}`, () => {
  const control = layout([{text: "HH HH\nHH", characterSpacing}], 200, 8);
  const enabled = layout([{text: "HH HH\nHH", characterSpacing, autoKerning: true}], 200, 8);
  assert.deepEqual(enabled, control);
  assert.deepEqual(layout([{text: "HH ", characterSpacing, autoKerning: true},
    {text: "HH\nHH", characterSpacing, autoKerning: true}], 200, 8), control);
});

for (const text of ["WAVE", "AVATAR", "AV"])
it(`keeps pair layout finite and restarts it at wraps: ${text}`, () => {
  const parts = [{text, autoKerning: true}];
  const whole = layout(parts, 200, 12, true)[0]!;
  assert.ok(Number.isFinite(whole.alignment));
  assert.ok(Number.isNaN(layout(parts)[0]!.alignment), "generic story layout retains its separate path");
  assert.ok(whole.alignment < layout([{text, autoKerning: false}], 200, 12, true)[0]!.alignment);
  assert.deepEqual(layout([...text].map(text => ({text, autoKerning: true})), 200, 12, true), [whole]);
  for (const separator of [" ", "", "\n"]) {
    const wrapped = layout([{text: text + separator + text, autoKerning: true}], whole.width + 0.01, 12, true);
    assert.deepEqual(wrapped.map(line => [line.text, line.alignment]), [[text, whole.alignment], [text, whole.alignment]]);
    for (const line of wrapped) assert.ok(Math.abs(line.width - whole.width) < 1e-9);
  }
});

it("does not apply pair alignment across a real formatting boundary", () => {
  const parts = [{text: "A", color: "FF0000"}, {text: "V", color: "0000FF"}];
  assert.deepEqual(layout(parts.map(part => ({...part, autoKerning: true})), 200, 12, true),
    layout(parts.map(part => ({...part, autoKerning: false})), 200, 12, true));
});

for (const characterSpacing of [-40, 0, 40])
it(`keeps tab and cached-field ownership around hard blanks: ${characterSpacing}`, () => {
  const text = "HH\u00a0HH", plain = layout([{text, characterSpacing}], 200, 8, true);
  const documentField: DocxDocumentField = {name: "sequence", id: 1, fixed: true, sequence: "Label", formulaFromCache: true};
  const field = layout([{text, characterSpacing, documentField}], 200, 8, true);
  assert.deepEqual(field, plain, "cached field text keeps its portion metrics");
  assert.deepEqual(layout([...text].map(text => ({text, characterSpacing, documentField: {...documentField}})), 200, 8, true), field);
  const tabbed = layout([{text: text + "\tHH", characterSpacing}], 200, 8, true);
  assert.ok(Number.isNaN(tabbed[0]!.alignment), "tabs retain their separate glue contract");
  const afterBreak = layout([{text: text + "\tHH\n" + text, characterSpacing}], 200, 8, true).at(-1)!;
  assert.deepEqual(afterBreak, plain[0], "a tab cannot poison the next line");
  assert.deepEqual(layout([{text, characterSpacing, autoKerning: true}], 200, 8, true), plain);
});

it("does not admit other tracked non-ASCII portions into Western alignment", () => {
  for (const text of ["HH\u2011HH", "HHéHH"])
    assert.ok(Number.isNaN(layout([{text, characterSpacing: 40}], 200, 8, true)[0]!.alignment));
});
