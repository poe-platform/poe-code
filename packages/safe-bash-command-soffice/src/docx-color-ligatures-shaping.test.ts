import assert from "node:assert/strict";
import {it} from "node:test";
import {docxBidiText} from "./docx-bidi.js";
import {docxLigatureParagraph, docxLigatureText} from "./docx-ligatures.js";

const base = {fontFamily: "Carlito" as const, size: 24, bold: false, italic: false, autoKerning: false};
const encode = (text: string) => new TextEncoder().encode(text);

it("keeps rounded paint advances after authored ligatures prime the font cache", () => {
  for (const text of ["ﬁ ﬃ", "office"]) {
    const length = encode(text).length;
    const line = docxBidiText(text, [{...base, autoKerning: true, start: 0, length}], false,
      new AbortController().signal, "ltr", undefined, true, false, true, true)!.line(0, length);
    assert.equal(line.glyphs.map(glyph => glyph.unicode).join(""), text);
    if (text === "office") assert.deepEqual(line.glyphs.map(glyph => [glyph.unicode, Number(glyph.x.toFixed(9))]),
      [["o", 0], ["ffi", 12.648], ["c", 32.016], ["e", 42.144]]);
  }
});

for (const fontFamily of ["Carlito", "Caladea", "NotoSerif", "Noto Sans", "Times New Roman", "Arial", "DejaVu Sans", "Courier", "Helvetica", "Times-Roman"] as const)
it(`matches whole-run optional clusters across bounded color probes (${fontFamily})`, () => {
  for (const bold of [false, true]) for (const italic of [false, true]) for (const autoKerning of [false, true]) {
    const properties = {...base, fontFamily, bold, italic, autoKerning};
    for (const text of ["office", "fluff", "staff", "often", "offffice", "offfffice", "offffffluff", "offfffffluff"]) {
      const shape = (split: number) => docxBidiText(text, [{...properties, start: 0, length: split, color: "000000"},
        {...properties, start: split, length: text.length - split, color: "FF0000"}], false, new AbortController().signal, "ltr", undefined, true, false, true, true)!.line(0, text.length);
      const whole = shape(text.length);
      for (let split = 1; split < text.length; split++) {
        if (!whole.glyphs.some(g => g.sourceOffset < split && g.sourceOffset + g.unicode.length > split)) continue;
        const colored = shape(split);
        assert.equal(colored.width, whole.width, "raw fitting width");
        assert.deepEqual(colored.glyphs.map(g => [g.id, g.unicode, g.advance]), whole.glyphs.map(g => [g.id, g.unicode, g.advance]), `${text} at ${split}`);
        for (const glyph of colored.glyphs) {
          assert.equal(glyph.style!.color, glyph.sourceOffset < split ? "000000" : "FF0000");
          assert.equal(text.slice(glyph.sourceOffset, glyph.sourceOffset + glyph.unicode.length), glyph.unicode);
        }
      }
    }
  }
});

it("retains genuine features, URI ownership and mark color boundaries", () => {
  for (const properties of [{bold: true}, {italic: true}, {fontFamily: "Arial" as const}, {size: 18}, {autoKerning: true},
    {characterSpacing: 1}, {characterSpacing: -1}, {uri: "https://example.org/link"}, {pageField: "PAGE" as const},
    {documentField: {id: 1, fixed: true, name: "title" as const}}]) {
    const runs = [{...base, start: 0, length: 2, color: "000000"}, {...base, ...properties, start: 2, length: 4, color: "FF0000"}];
    const glyphs = docxBidiText("office", runs, false, new AbortController().signal, "ltr", undefined, true, false, true, true)!.line(0, 6).glyphs;
    assert.ok(!glyphs.some(g => g.unicode === "ffi"));
    assert.equal(glyphs.filter(g => g.style?.color === "000000").map(g => g.unicode).join(""), "of");
    assert.equal(glyphs.filter(g => g.style?.color === "FF0000").map(g => g.unicode).join(""), "fice");
  }
  const text = "a\u0301 office", runs = [{...base, start: 0, length: 1, color: "000000"}, {...base, start: 1, length: encode(text).length - 1, color: "FF0000"}];
  const glyphs = docxBidiText(text, runs, false, new AbortController().signal, "ltr", undefined, true, false, true, true)!.line(0, encode(text).length).glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), text);
  assert.equal(glyphs[0]!.style!.color, "000000");
  assert.equal(glyphs[1]!.style!.color, "FF0000");
});

it("keeps literal glyph cache identity independent of later color-boundary probes", () => {
  const literal = "ﬃ ﬁ", length = encode(literal).length;
  for (const text of [literal, "office", literal, "office"]) {
    const runs = text === literal ? [{...base, start: 0, length, color: "000000"}]
      : [{...base, start: 0, length: 2, color: "000000"}, {...base, start: 2, length: 4, color: "FF0000"}];
    const glyphs = docxBidiText(text, runs, false, new AbortController().signal, "ltr", undefined, true, false, true, true)!.line(0, encode(text).length).glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), text);
    if (text === "office") assert.deepEqual(glyphs.map(g => g.unicode), ["o", "ffi", "c", "e"]);
  }
});

it("preserves colored cluster ownership across retained and synchronous shaping windows", async () => {
  const text = "A ".repeat(33000) + "office " + "f".repeat(18000) + "ice", bytes = encode(text), split = 66002;
  const styles = [{...base, start: 0, length: split, color: "000000"}, {...base, start: split, length: bytes.length - split, color: "FF0000"}];
  const controller = new AbortController();
  const retained = await docxLigatureParagraph(async function* (range) {
    const first = range?.start ?? 0, last = Math.min(bytes.length, first + (range?.length ?? bytes.length));
    for (let offset = first; offset < last; offset += 4096) yield bytes.subarray(offset, Math.min(last, offset + 4096));
  }, async function* () {yield* styles;}, false, controller.signal);
  const sync = docxLigatureText(text, styles, false, controller.signal)!;
  for (const shaped of [retained!, sync]) {
    const line = await shaped.line(66000, bytes.length);
    assert.ok("segments" in line);
    let actual = "", ffi = 0;
    for await (const {line: segment} of line.segments()) {
      assert.ok(segment.glyphs.length <= 16384);
      for (const glyph of segment.glyphs) {
        actual += glyph.unicode;
        if (glyph.unicode === "ffi") {ffi++; if (ffi === 1) assert.equal(glyph.style!.color, "000000");}
      }
    }
    assert.equal(actual, text.slice(66000));
    assert.equal(ffi, 2);
  }
  controller.abort();
  assert.throws(() => sync.line(0, bytes.length), {name: "AbortError"});
  await assert.rejects(retained!.line(0, bytes.length), {name: "AbortError"});
});
