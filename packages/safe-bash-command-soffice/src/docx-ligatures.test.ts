import assert from "node:assert/strict";
import {it} from "node:test";
import {docxLigatureParagraph} from "./docx-ligatures.js";
import {docxBidiText} from "./docx-bidi.js";

const encode = (value: string) => new TextEncoder().encode(value);
const style = {bold: false, italic: false, size: 12, fontFamily: "Carlito" as const, autoKerning: false};

for (const [size, plainWidth, kernedWidth] of [[11, 111.04736328125, 110.51025390625],
  [12, 121.142578125, 120.556640625], [24, 242.28515625, 241.11328125]] as const)
for (const autoKerning of [false, true]) it(`keeps ligature fitting advances separate from paint (${size}, kern ${autoKerning})`, () => {
  const text = "staff often left office fluff", length = encode(text).length;
  const shaped = docxBidiText(text, [{...style, size, autoKerning, start: 0, length}], false,
    new AbortController().signal, "ltr", undefined, true, false, true, true)!;
  const line = shaped.line(0, length);
  assert.equal(line.width, autoKerning ? kernedWidth : plainWidth);
  assert.equal(shaped.widthAt(0), size * (801 - (autoKerning ? 23 : 0)) / 2048);
  assert.equal(Array.from({length}, (_, byte) => shaped.widthAt(byte)).reduce((sum, width) => sum + width, 0), line.width);
  assert.equal(line.glyphs.reduce((sum, glyph) => sum + glyph.advance, 0), line.width);
  assert.notEqual(line.glyphs[1]!.x, shaped.widthAt(0));
  const shared = docxBidiText(text, [{...style, size, autoKerning, start: 0, length}], false,
    new AbortController().signal, "ltr", undefined, true, false, false, true)!.line(0, length);
  assert.equal(shared.width, line.width);
  let position = 0;
  for (const [i, glyph] of shared.glyphs.entries()) {
    assert.equal(glyph.x, position, "shared hosts keep their previous glyph positions");
    assert.equal(glyph.advance, line.glyphs[i]!.advance);
    position += glyph.advance;
  }
});

it("bounds retained text and style windows, including a single oversized line", async () => {
  const bytes = encode("f".repeat(70000));
  let largestRead = 0, visitedStyles = 0;
  const stream = async function* (range = {start: 0, length: bytes.length}) {
    largestRead = Math.max(largestRead, range.length);
    assert.ok(range.length <= 16384);
    for (let offset = range.start; offset < Math.min(bytes.length, range.start + range.length); offset += 1024)
      yield bytes.subarray(offset, Math.min(offset + 1024, range.start + range.length, bytes.length));
  };
  const runs = async function* () {
    for (let start = 0; start < bytes.length; start++) {visitedStyles++; yield {...style, start, length: 1};}
  };
  const shaped = await docxLigatureParagraph(stream, runs, false, new AbortController().signal);
  assert.ok(shaped);
  const first = await shaped.fontAt(0);
  assert.equal(first!.style!.fontFamily, "Carlito");
  assert.ok(shaped.widthAt(0) > 0);
  for (let byte = 1; byte < bytes.length; byte++) {
    await shaped.fontAt(byte);
    // Each ff cluster owns its complete advance on its first character.
    assert.equal(shaped.widthAt(byte) > 0, byte % 2 === 0);
  }
  const line = await shaped.line(0, bytes.length);
  assert.ok("segments" in line);
  let text = "", width = 0, segments = 0;
  for await (const segment of line.segments()) {
    assert.equal(segment.left, width);
    assert.ok(segment.line.glyphs.length <= 8192);
    assert.ok(segment.line.glyphs.every(g => g.unicode === "ff"));
    text += segment.line.text; width += segment.line.width; segments++;
  }
  assert.equal(text, new TextDecoder().decode(bytes));
  assert.equal(width, line.width);
  assert.ok(segments > 1 && largestRead === 16384);
  assert.ok(visitedStyles < bytes.length * 6, "style traversal must stay linear across windows");
});

it("preserves multibyte source text at retained shaping-window edges", async () => {
  const value = "é".repeat(2046) + "office" + "x".repeat(4090) + "office", bytes = encode(value);
  const stream = async function* (range = {start: 0, length: bytes.length}) {
    for (let offset = range.start; offset < Math.min(bytes.length, range.start + range.length); offset += 1023)
      yield bytes.subarray(offset, Math.min(offset + 1023, range.start + range.length, bytes.length));
  };
  const runs = async function* () {yield {...style, start: 0, length: bytes.length};};
  const shaped = await docxLigatureParagraph(stream, runs, false, new AbortController().signal);
  assert.ok(shaped);
  for (const byte of [4092, 4093, 4094, 4095, 8188, 8189, 8190, 8191]) await shaped.fontAt(byte);
  const line = await shaped.line(0, bytes.length);
  assert.ok(!("segments" in line));
  assert.equal(line.text, value);
  assert.equal(line.glyphs.filter(g => g.unicode === "ffi").length, 2);
});

it("cancels during retained ligature admission without reading the remaining text", async () => {
  const controller = new AbortController(), reason = new Error("cancel admission");
  let reads = 0;
  await assert.rejects(() => docxLigatureParagraph(async function* () {
    reads++; yield encode("staff"); controller.abort(reason); yield encode(" office");
  }, undefined, false, controller.signal), (error: unknown) => error === reason);
  assert.equal(reads, 1);
});

it("keeps ffi and outgoing pair kerning across measurement windows", async () => {
  const value = "A".repeat(4089) + "office" + "AV".repeat(2100), bytes = encode(value);
  const stream = async function* (range = {start: 0, length: bytes.length}) {yield bytes.subarray(range.start, range.start + range.length);};
  const runs = async function* () {yield {...style, autoKerning: true, start: 0, length: bytes.length};};
  const shaped = (await docxLigatureParagraph(stream, runs, false, new AbortController().signal))!;
  const line = await shaped.line(0, bytes.length);
  assert.ok(!("segments" in line));
  let measured = 0;
  for (let byte = 0; byte < bytes.length; byte++) {
    await shaped.fontAt(byte);
    measured += shaped.widthAt(byte);
    if (byte === 4090) assert.equal(shaped.widthAt(byte), line.glyphs.find(g => g.unicode === "ffi")!.advance);
    if (byte === 4091 || byte === 4092) assert.equal(shaped.widthAt(byte), 0);
  }
  assert.ok(Math.abs(measured - line.width) < 0.000001);
});

for (const characterSpacing of [-1, 1]) it(`preserves required shaping in a tracked retained window ${characterSpacing}`, async () => {
  const bytes = encode("office لا"), signal = new AbortController().signal;
  const stream = async function* (range = {start: 0, length: bytes.length}) {yield bytes.subarray(range.start, range.start + range.length);};
  const runs = async function* () {yield {...style, characterSpacing, start: 0, length: bytes.length};};
  const shaped = await docxLigatureParagraph(stream, runs, false, signal);
  assert.ok(shaped);
  const line = await shaped.line(0, bytes.length);
  assert.ok(!("segments" in line));
  assert.deepEqual(line.glyphs.map(g => g.unicode), [..."office ", "لا"]);
});

for (const characterSpacing of [-1, 1]) for (const autoKerning of [false, true])
it(`preserves required buffered shaping with tracking ${characterSpacing}, kern ${autoKerning}`, () => {
  const text = "staff لا A\u0301", bytes = encode(text);
  const shaped = docxBidiText(text, [{...style, autoKerning, characterSpacing, start: 0, length: bytes.length}], false, new AbortController().signal)!;
  const line = shaped.line(0, bytes.length);
  assert.equal(line.text, text);
  assert.deepEqual(line.glyphs.map(g => g.unicode), [..."staff ", "لا", " ", "Á"]);
  assert.ok(line.glyphs.every(g => g.id !== 0));
  // Carlito's st pair subtracts 23 font units only when pair kerning is on.
  const plain = docxBidiText(text, [{...style, autoKerning, start: 0, length: bytes.length}], false, new AbortController().signal)!;
  assert.equal(plain.widthAt(0), style.size * (801 - (autoKerning ? 23 : 0)) / 2048);
  assert.equal(shaped.widthAt(0), plain.widthAt(0) + characterSpacing / 20);
});
