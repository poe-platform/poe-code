import assert from "node:assert/strict";
import {it} from "node:test";
import fontkit from "@pdf-lib/fontkit";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createStoredZipArchive, createSofficeCommand, runSofficeCliSync} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import {docxLigatureText} from "./docx-ligatures.js";
import reference from "./fixtures/docx-equivalent-ligatures.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const base = {fontFamily: "Carlito" as const, size: 24, bold: false, italic: false, autoKerning: true};

// Actual LibreOffice WASM 24.8.8, Matbee 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: identical runs preserve the
// whole-run cluster and paint under all three authored kerning controls.
for (const sync of [false, true]) for (const expected of reference.cases)
it(`preserves recorded equivalent-run ligatures (${expected.id}, sync ${sync})`, async () => {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({...reference.parts, "word/document.xml": expected.document}).map(([name, text]) => [name, encode(text)])));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(sync ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, expected.pages);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => g.unicode), expected.glyphs.map(g => g.text));
    for (const [i, glyph] of glyphs.entries()) {
      const wanted = expected.glyphs[i]!;
      assert.equal(glyph.fontName, "Carlito-Regular");
      assert.equal(glyph.fontSize, wanted.size);
      assert.ok(Math.abs(glyph.matrix[4] - wanted.x) < 0.0001);
      assert.ok(Math.abs(792 - glyph.baselineY - wanted.y) < 0.0001);
    }
  } finally {await fs.destroy();}
});

for (const properties of [{autoKerning: false}, {color: "FF0000"}, {bold: true}, {italic: true}, {size: 18}, {fontFamily: "Arial" as const},
  {characterSpacing: 1}, {characterSpacing: -1}, {uri: "https://example.org/link"},
  {pageField: "PAGE" as const}, {documentField: {id: 1, fixed: true, name: "title" as const}}])
it(`preserves a genuine run boundary ${JSON.stringify(properties)}`, () => {
  const styles = [{...base, start: 0, length: 2}, {...base, ...properties, start: 2, length: 4}];
  const shaped = docxBidiText("office", styles, false, new AbortController().signal, "ltr", undefined, true, false, true)!;
  const glyphs = shaped.line(0, 6).glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "office");
  assert.ok(!glyphs.some(g => g.unicode === "ffi"));
  assert.equal(glyphs.filter(g => g.style === styles[0]).map(g => g.unicode).join(""), "of");
  assert.equal(glyphs.filter(g => g.style === styles[1]).map(g => g.unicode).join(""), "fice");
});

it("keeps same-URI clusters and source ownership without joining different links", () => {
  for (const same of [true, false]) {
    const styles = [{...base, start: 0, length: 2, uri: "https://example.org/a"},
      {...base, start: 2, length: 4, uri: `https://example.org/${same ? "a" : "b"}`}];
    const glyphs = docxBidiText("office", styles, false, new AbortController().signal, "ltr", undefined, true, false, true)!.line(0, 6).glyphs;
    assert.equal(glyphs.some(g => g.unicode === "ffi"), same);
    for (const glyph of glyphs) {
      assert.equal("office".slice(glyph.sourceOffset, glyph.sourceOffset + glyph.unicode.length), glyph.unicode);
      assert.equal(glyph.style, styles[glyph.sourceOffset < 2 ? 0 : 1]);
    }
  }
});

for (const characterSpacing of [-1, 1])
it(`keeps optional clusters disabled across equally tracked runs (${characterSpacing})`, () => {
  const styles = [{...base, characterSpacing, start: 0, length: 2}, {...base, characterSpacing, start: 2, length: 4}];
  const glyphs = docxBidiText("office", styles, false, new AbortController().signal, "ltr", undefined, true, false, true)!.line(0, 6).glyphs;
  assert.deepEqual(glyphs.map(g => g.unicode), [..."office"]);
});

for (const autoKerning of [false, true])
it(`keeps fitting and outgoing pair kerning in equivalent Latin runs (${autoKerning})`, () => {
  const text = "office AVATAR", style = {...base, autoKerning};
  const whole = docxBidiText(text, [{...style, start: 0, length: text.length}], false, new AbortController().signal, "ltr", undefined, true, false, true, true)!;
  const split = docxBidiText(text, [{...style, start: 0, length: 2}, {...style, start: 2, length: 6}, {...style, start: 8, length: 5}], false, new AbortController().signal, "ltr", undefined, true, false, true, true)!;
  assert.equal(split.line(0, text.length).width, whole.line(0, text.length).width);
  for (let byte = 0; byte < text.length; byte++) assert.equal(split.widthAt(byte), whole.widthAt(byte));
  assert.deepEqual(split.line(0, text.length).glyphs.map(g => [g.unicode, g.sourceOffset, g.x, g.advance]),
    whole.line(0, text.length).glyphs.map(g => [g.unicode, g.sourceOffset, g.x, g.advance]));
});

it("leaves other host portion rules unchanged", () => {
  const styles = [{...base, start: 0, length: 2}, {...base, start: 2, length: 4}];
  const glyphs = docxBidiText("office", styles, false, new AbortController().signal)!.line(0, 6).glyphs;
  assert.deepEqual(glyphs.map(g => g.unicode), ["o", "f", "fi", "c", "e"]);
});

it("retains object and mixed-script shaping boundaries", () => {
  const signal = new AbortController().signal;
  const object = docxBidiText("of\ufffcfice", [{...base, start: 0, length: 2}, {...base, start: 2, length: 3, image: {width: 6, height: 8}},
    {...base, start: 5, length: 4}], false, signal, "ltr", undefined, true, false, true)!.line(0, 9);
  assert.equal(object.images.length, 1);
  assert.ok(!object.glyphs.some(g => g.unicode === "ffi"));
  const text = "office لا", styles = [{...base, start: 0, length: 2}, {...base, start: 2, length: encode(text).length - 2}];
  const mixed = docxBidiText(text, styles, false, signal, "ltr", undefined, true, false, true)!.line(0, encode(text).length);
  assert.ok(mixed.glyphs.some(g => g.unicode === "لا"), "required Arabic shaping remains active");
  assert.ok(!mixed.glyphs.some(g => g.unicode === "ffi"), "kerning-enabled mixed-script exception remains scoped");
});

it("keeps equivalent-run clusters and source offsets across bounded windows", t => {
  const create = fontkit.create;
  let largest = 0;
  t.mock.method(fontkit, "create", (...args: Parameters<typeof create>) => {
    const font = create(...args), layout = font.layout;
    t.mock.method(font, "layout", (...args: Parameters<typeof layout>) => {
      const bytes = encode(args[0]).length; largest = Math.max(largest, bytes);
      assert.ok(bytes <= 16384);
      return layout.apply(font, args);
    });
    return font;
  });
  const pieces = ["A".repeat(4094), "of", "fi", "ce ", "A".repeat(12279), "of", "fi", "ce ", "A".repeat(49613), "of", "fi", "ce"];
  let start = 0;
  const styles = pieces.map(text => {const run = {...base, bold: true, italic: true, start, length: text.length}; start += text.length; return run;});
  const text = pieces.join(""), shaped = docxLigatureText(text, styles, false, new AbortController().signal)!;
  assert.ok(text.length > 65536 && shaped);
  const line = shaped.line(0, text.length);
  assert.ok("segments" in line);
  let source = "", offset = 0, clusters = 0;
  for (const segment of line.segments()) {
    assert.ok(segment.line.glyphs.length <= 16384);
    for (const glyph of segment.line.glyphs) {
      assert.equal(text.slice(offset + glyph.sourceOffset, offset + glyph.sourceOffset + glyph.unicode.length), glyph.unicode);
      source += glyph.unicode;
      if (glyph.unicode === "ffi") clusters++;
    }
    offset = segment.end;
  }
  assert.equal(source, text);
  assert.equal(clusters, 3);
  assert.ok(largest > 4096 && largest <= 16384);
  for (const byte of [4095, 4096, 4097, 16381, 16382, 16383]) {
    shaped.fontAt(byte);
    assert.equal(shaped.widthAt(byte) > 0, byte === 4095 || byte === 16381);
  }
});
