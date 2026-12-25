import assert from "node:assert/strict";
import {it} from "node:test";
import fontkit from "@pdf-lib/fontkit";
import {docxLigatureParagraph, docxLigatureText} from "./docx-ligatures.js";
import {docxBidiText} from "./docx-bidi.js";

const encode = (value: string) => new TextEncoder().encode(value);
const style = {bold: false, italic: false, size: 12, fontFamily: "Carlito" as const, autoKerning: false};

it("bounds synchronous shaping and paint segments across UTF-8 and ligature edges", t => {
  const create = fontkit.create;
  let largest = 0;
  t.mock.method(fontkit, "create", (...args: Parameters<typeof create>) => {
    const font = create(...args), layout = font.layout;
    t.mock.method(font, "layout", (...args: Parameters<typeof layout>) => {
      largest = Math.max(largest, encode(args[0]).length);
      assert.ok(encode(args[0]).length <= 16384);
      return layout.apply(font, args);
    });
    return font;
  });
  const text = "é".repeat(2046) + "office" + "f".repeat(70000), length = encode(text).length;
  const controller = new AbortController();
  const shaped = docxLigatureText(text, [{...style, start: 0, length}], false, controller.signal)!;
  assert.ok(shaped);
  let measured = 0;
  for (let byte = 0; byte < length; byte++) measured += shaped.widthAt(byte);
  const line = shaped.line(0, length);
  assert.ok("segments" in line);
  assert.ok(line.glyphs.length <= 16384);
  let actual = "", width = 0, count = 0;
  for (const segment of line.segments()) {
    assert.equal(segment.left, width);
    assert.ok(segment.line.glyphs.length <= 16384);
    actual += segment.line.glyphs.map(g => g.unicode).join("");
    width += segment.line.width; count++;
  }
  assert.equal(actual, text);
  assert.equal(width, line.width);
  assert.equal(measured, line.width);
  assert.ok(count > 1 && largest === 16384);
  const iterator = line.segments();
  iterator.next();
  const reason = new Error("cancel synchronous paint segment");
  controller.abort(reason);
  assert.throws(() => iterator.next(), (error: unknown) => error === reason);
  assert.throws(() => shaped.widthAt(0), (error: unknown) => error === reason);
});

for (const autoKerning of [false, true]) it(`keeps long synchronous run features and fitting widths (kern ${autoKerning})`, () => {
  const prefix = "A ".repeat(33000), tail = "office office office office office";
  const text = prefix + tail, length = encode(text).length;
  const styles = [{...style, autoKerning, start: 0, length: prefix.length},
    ...[-1, 0, 1, 0, 0].map((characterSpacing, index) => ({...style, autoKerning, characterSpacing,
      start: prefix.length + index * 7, length: index === 4 ? 6 : 7,
      ...(index === 3 ? {fontFamily: "Arial" as const} : {})}))];
  const shaped = docxLigatureText(text, styles, false, new AbortController().signal)!;
  assert.ok(shaped);
  const line = shaped.line(prefix.length, length);
  const control = docxLigatureText(tail, styles.slice(1).map(run => ({...run, start: run.start - prefix.length})), false, new AbortController().signal)!.line(0, tail.length);
  assert.equal(line.width, control.width);
  assert.deepEqual(line.glyphs.map(g => [g.unicode, g.id, g.x, g.advance, g.font.postScriptName]),
    control.glyphs.map(g => [g.unicode, g.id, g.x, g.advance, g.font.postScriptName]));
  assert.equal(line.glyphs.filter(g => g.unicode === "ffi").length, 2);
  assert.deepEqual([shaped.widthAt(prefix.length + 8), shaped.widthAt(prefix.length + 9), shaped.widthAt(prefix.length + 10)],
    [control.glyphs.find(g => g.unicode === "ffi")!.advance, 0, 0]);
});

it("preserves synchronous link ownership across long shaping windows", () => {
  const prefix = "A ".repeat(33000), tail = "office Before open after";
  const uri = "https://example.org/open";
  const runs = [{text: prefix + "office Before "}, {text: "open", uri}, {text: " after"}];
  let start = 0;
  const styles = runs.map(run => {
    const selected = {...style, start, length: run.text.length, uri: run.uri};
    start += selected.length;
    return selected;
  });
  const shaped = docxLigatureText(prefix + tail, styles, false, new AbortController().signal)!;
  const glyphs = shaped.line(prefix.length, start).glyphs;
  assert.equal(glyphs.filter(glyph => glyph.style?.uri === uri).map(glyph => glyph.unicode).join(""), "open");
  assert.equal(glyphs.filter(glyph => !glyph.style?.uri).map(glyph => glyph.unicode).join(""), "office Before  after");
});

it("keeps long non-ligature and tracked text on the existing plain path", () => {
  const signal = new AbortController().signal;
  for (const [text, properties] of [["plain ".repeat(12000), {}], ["office ".repeat(10000), {fontFamily: "Arial" as const}],
    ["office ".repeat(10000), {characterSpacing: 1}]] as const)
    assert.equal(docxLigatureText(text, [{...style, ...properties, start: 0, length: text.length}], false, signal), undefined);
});

it("cancels a synchronous admission scan before the final ligature window", t => {
  const text = "A ".repeat(40000) + "office", controller = new AbortController(), reason = new Error("cancel admission scan");
  const check = controller.signal.throwIfAborted.bind(controller.signal);
  let checks = 0;
  t.mock.method(controller.signal, "throwIfAborted", () => {if (++checks === 10000) controller.abort(reason); check();});
  assert.throws(() => docxLigatureText(text, [{...style, start: 0, length: text.length}], false, controller.signal), (error: unknown) => error === reason);
  assert.equal(checks, 10000);
});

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

for (const autoKerning of [false, true]) it(`keeps retained URI ownership separate from visual continuity (kern ${autoKerning})`, async () => {
  const prefix = "é".repeat(2045) + " A", label = "V office", middle = " after " + "office ".repeat(1754);
  const secondLabel = "office staff", suffix = " after";
  const value = prefix + label + middle + secondLabel + suffix, bytes = encode(value);
  const uri = {position: 17, size: 29}, secondUri = {position: 46, size: 31};
  const stream = async function* (range = {start: 0, length: bytes.length}) {
    assert.ok(range.length <= 16384);
    for (let offset = range.start; offset < Math.min(bytes.length, range.start + range.length); offset += 1023)
      yield bytes.subarray(offset, Math.min(offset + 1023, range.start + range.length, bytes.length));
  };
  const properties = {...style, autoKerning};
  const runs = async function* () {
    yield {...properties, start: 0, length: encode(prefix).length};
    yield {...properties, start: encode(prefix).length, length: encode(label).length, uri};
    yield {...properties, start: encode(prefix + label).length, length: encode(middle).length};
    yield {...properties, start: encode(prefix + label + middle).length, length: encode(secondLabel).length, uri: secondUri};
    yield {...properties, start: encode(prefix + label + middle + secondLabel).length, length: encode(suffix).length};
  };
  const shaped = (await docxLigatureParagraph(stream, runs, false, new AbortController().signal))!;
  const line = await shaped.line(0, bytes.length);
  assert.ok("segments" in line);
  let actual = "", linked = "", secondLinked = "", width = 0;
  for await (const segment of line.segments()) {
    actual += segment.line.glyphs.map(glyph => glyph.unicode).join("");
    linked += segment.line.glyphs.filter(glyph => glyph.style?.uri === uri).map(glyph => glyph.unicode).join("");
    secondLinked += segment.line.glyphs.filter(glyph => glyph.style?.uri === secondUri).map(glyph => glyph.unicode).join("");
    width += segment.line.width;
  }
  assert.equal(actual, value);
  assert.equal(linked, label);
  assert.equal(secondLinked, secondLabel);
  const control = (await docxLigatureParagraph(stream, async function* () {
    yield {...properties, start: 0, length: bytes.length};
  }, false, new AbortController().signal))!;
  assert.equal(width, (await control.line(0, bytes.length)).width);
  const tail = await shaped.line(encode(prefix).length - 1, encode(prefix + label + " after").length);
  const plain = await control.line(encode(prefix).length - 1, encode(prefix + label + " after").length);
  assert.deepEqual(tail.glyphs.map(g => [g.unicode, g.id, g.x, g.advance]), plain.glyphs.map(g => [g.unicode, g.id, g.x, g.advance]));
});

it("preserves repeated small-cap expansions, formatting and linked source ranges", async () => {
  const prefix = "ﬀ ﬃ ﬄ ﬁ ﬂ open", control = "ff ffi ffl fi fl open", suffix = " after";
  const text = prefix + suffix, bytes = encode(text), uri = {position: 10, size: 20};
  const properties = {...style, bold: true, italic: true, smallCaps: true};
  const shaped = (await docxLigatureParagraph(async function* (range = {start: 0, length: bytes.length}) {
    yield bytes.subarray(range.start, range.start + range.length);
  }, async function* () {
    yield {...properties, start: 0, length: encode(prefix).length, uri};
    yield {...style, start: encode(prefix).length, length: suffix.length};
  }, false, new AbortController().signal))!;
  const line = await shaped.line(0, bytes.length);
  const expected = docxLigatureText(control + suffix, [
    {...properties, start: 0, length: control.length}, {...style, start: control.length, length: suffix.length}
  ], false, new AbortController().signal)!.line(0, control.length + suffix.length);
  assert.equal(line.glyphs.map(g => g.unicode).join(""), control.toUpperCase() + suffix);
  assert.equal(line.glyphs.filter(g => g.style?.uri === uri).map(g => g.unicode).join(""), control.toUpperCase());
  assert.deepEqual(line.glyphs.map(g => [g.id, g.size, g.x, g.advance, g.font.postScriptName]),
    expected.glyphs.map(g => [g.id, g.size, g.x, g.advance, g.font.postScriptName]));
});

for (const sync of [false, true]) it(`trims expanded glyphs at authored byte boundaries (sync ${sync})`, async () => {
  const prefix = "office " + "x".repeat(4085) + " ", middle = " AV " + "x".repeat(12280) + " ";
  const pieces = [prefix, "ﬃ", middle, "ﬃ", " office after"], value = pieces.join("");
  const text = value + "x".repeat(66000), bytes = encode(text), uri = {position: 20, size: 30};
  let start = 0;
  const styles = [...pieces, "x".repeat(66000)].map((part, index) => {
    const run = {...style, autoKerning: true, start, length: encode(part).length,
      ...([1, 3].includes(index) ? {smallCaps: true, uri} : {})};
    start += run.length;
    return run;
  });
  const signal = new AbortController().signal;
  const shaped = sync ? docxLigatureText(text, styles, false, signal)! : (await docxLigatureParagraph(async function* (range = {start: 0, length: bytes.length}) {
    assert.ok(range.length <= 16384);
    for (let offset = range.start; offset < Math.min(bytes.length, range.start + range.length); offset += 1023)
      yield bytes.subarray(offset, Math.min(offset + 1023, range.start + range.length, bytes.length));
  }, async function* () {yield* styles;}, false, signal))!;
  const length = encode(value).length, line = await shaped.line(0, length);
  assert.ok("segments" in line);
  let actual = "", linked = "", width = 0;
  for await (const segment of line.segments()) {
    actual += segment.line.glyphs.map(g => g.unicode).join("");
    linked += segment.line.glyphs.filter(g => g.style?.uri === uri).map(g => g.unicode).join("");
    width += segment.line.width;
  }
  assert.equal(actual, value.replaceAll("ﬃ", "FFI"));
  assert.equal(linked, "FFIFFI");
  assert.equal(width, line.width);
  let measured = 0;
  for (let byte = 0; byte < length; byte++) {
    await shaped.fontAt(byte);
    measured += shaped.widthAt(byte);
  }
  assert.ok(Math.abs(measured - width) < 0.000001);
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

it("keeps scaled line lookahead on complete UTF-8 characters", async () => {
  const bytes = encode("office " + "x".repeat(4090) + "é after");
  const shaped = (await docxLigatureParagraph(async function* (range = {start: 0, length: bytes.length}) {
    assert.ok(range.length <= 16384);
    yield bytes.subarray(range.start, range.start + range.length);
  }, async function* () {
    yield {...style, start: 0, length: bytes.length, horizontalScale: 150};
  }, false, new AbortController().signal))!;
  const line = await shaped.line(0, 2, 100);
  assert.equal(line.glyphs.map(glyph => glyph.unicode).join(""), "of");
});
