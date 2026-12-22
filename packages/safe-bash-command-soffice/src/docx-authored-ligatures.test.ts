import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, writeFuseFile, readFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import {docxPdfFont, isDocxSimpleScript} from "./docx-pdf-font.js";
import reference from "./fixtures/docx-authored-ligatures.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);

// Actual LibreOffice WASM 24.8.8, Matbee 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The reference extractor
// groups fallback-font text separately; recorded characters use visual order.
// Mixed Carlito references disambiguate shared glyph IDs with ActualText:
// record that logical spelling, not the raw trace's aliased ToUnicode text.
const paragraphs = [false, true].map(literalFirst => {
  const base = reference.cases.find(item => item.id === "calibri-literal-ffi")!;
  const texts = literalFirst ? ["ﬁ ﬃ", "fi ffi after"] : ["fi ffi after", "ﬁ ﬃ"];
  const text = texts.join("");
  return {...base, id: `plain-and-shaped-${literalFirst}`, text,
    document: base.document.replace(`<w:p><w:r><w:t>${base.text}</w:t></w:r></w:p>`,
      texts.map(value => `<w:p><w:r><w:rPr><w:kern w:val="0"/></w:rPr><w:t>${value}</w:t></w:r></w:p>`).join("")),
    characters: [...text].map(character => [character, "Carlito", 12]), baseline: undefined};
});
for (const sync of [false, true]) for (const expected of [...reference.cases, ...paragraphs])
it(`preserves authored ligature identity and recorded font selection (${expected.id}, sync ${sync})`, async () => {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({...reference.parts, "word/document.xml": expected.document, "word/styles.xml": expected.styles}).map(([name, text]) => [name, encode(text)])));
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
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text);
    if (expected.baseline !== undefined) for (const glyph of glyphs)
      assert.ok(Math.abs(792 - glyph.baselineY - expected.baseline) < 0.0001, "selected face retains the recorded whole-line baseline");
    // Keep authored presentation characters intact even where an ASCII control
    // forms optional clusters. Normalize the two recorded PDF font-name aliases.
    const characters = glyphs.flatMap(g => [...g.unicode].map(character => [character, g.fontName, g.fontSize]));
    assert.deepEqual(characters, expected.characters.map(([character, font, size]) => [character, font === "Carlito" ? "Carlito-Regular" : font === "LiberationSans-BoldItali" ? "LiberationSans-BoldItalic" : font, size]));
    for (const character of ["ﬁ", "ﬃ"].filter(value => expected.text.includes(value))) {
      const literal = glyphs.find(glyph => glyph.unicode === character)!;
      assert.ok(literal, "authored ligature stays one Unicode scalar in ToUnicode");
      assert.equal(literal.fontSize, 12);
    }
  } finally {await fs.destroy();}
});

it("keeps unqualified presentation characters and complex scripts guarded", () => {
  for (const character of ["ﬀ", "ﬂ", "ﬄ", "ﬅ", "ﬆ", "\ufb1d", "\u0905"]) {
    assert.equal(isDocxSimpleScript(character.codePointAt(0)!), false);
    assert.throws(() => docxPdfFont(character, false, false, "Carlito"), {code: "E_CAPABILITY"});
  }
});

for (const literalFirst of [false, true]) it(`preserves source spelling across cached layouts (literal first ${literalFirst})`, () => {
  const literal = "ﬁ ﬃ after", ascii = "fi ffi after";
  const texts = literalFirst ? [literal, ascii, literal] : [ascii, literal, ascii];
  for (const text of texts) {
    const length = encode(text).length;
    const shaped = docxBidiText(text, [{start: 0, length, size: 12, fontFamily: "Carlito", bold: literalFirst, italic: true}],
      false, new AbortController().signal, "ltr", undefined, false, false, false, true)!;
    const line = shaped.line(0, length);
    assert.equal(line.glyphs.map(glyph => glyph.unicode).join(""), text);
    for (const glyph of line.glyphs) assert.equal(text.slice(glyph.index, glyph.index + glyph.unicode.length), glyph.unicode);
    assert.equal(line.glyphs.reduce((sum, glyph) => sum + glyph.advance, 0), line.width);
  }
});
