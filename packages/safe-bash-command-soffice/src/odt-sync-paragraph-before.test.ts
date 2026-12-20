import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCliSync } from "./index.js";
import { odtPdfBlocks } from "./odt-blocks.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(properties: string, {parent = "", defaults = "", count = 3, height = 792} = {}) {
  return {
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph" style:parent-style-name="Parent"><style:paragraph-properties ${properties}/></style:style><style:style style:name="T" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"/></style:style></office:automatic-styles><office:body><office:text>${Array.from({length: count}, (_, i) => `<text:p text:style-name="P"><text:span text:style-name="T">Line ${String(i + 1).padStart(2, "0")}.</text:span></text:p>`).join("")}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${defaults}<style:style style:name="Parent" style:family="paragraph"><style:paragraph-properties ${parent}/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="${height}pt" fo:margin="72pt" fo:margin-bottom="${height === 792 ? 72 : 54}pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
  };
}
function convert(parts: ReturnType<typeof document>) {
  const input = createStoredZipArchive(parts), original = input.slice();
  const files = new Map([["/input.odt", input], ["/input.pdf", encode("previous PDF")]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  assert.deepEqual(input, original);
  return PdfDocument.load(files.get("/input.pdf")!);
}

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM controls.
// Top applies to the first paragraph and adds to the preceding bottom margin.
for (const [name, properties, parent, recorded] of [
  ["zero", 'fo:margin-top="0pt" fo:margin-bottom="0pt"', "", [83.25, 97.05, 110.85]],
  ["direct six", 'fo:margin-top="6pt" fo:margin-bottom="0pt"', "", [89.25, 109.05, 128.85]],
  ["direct twelve", 'fo:margin-top="12pt" fo:margin-bottom="0pt"', "", [95.25, 121.05, 146.85]],
  ["named inherited six", "", 'fo:margin-top="6pt" fo:margin-bottom="0pt"', [89.25, 109.05, 128.85]],
  ["mixed top six bottom five", 'fo:margin-top="6pt" fo:margin-bottom="5pt"', "", [89.25, 114.05, 138.85]]
] as const) it(`sync ODT preserves recorded ${name} paragraph before spacing`, () => {
  const pdf = convert(document(properties, {parent}));
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Line 01.Line 02.Line 03.");
  assert.ok(glyphs.every(g => g.fontName.split("+").at(-1) === "LiberationSans" && g.fontSize === 12));
  assert.ok(glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
  const baselines = [...new Set(glyphs.map(g => page.height - g.matrix[5]))];
  assert.equal(baselines.length, 3);
  for (const [i, expected] of recorded.entries()) assert.ok(Math.abs(baselines[i]! - expected) < 0.0001, `${baselines}`);
});

it("sync ODT resolves vertical margin pairs through named styles and document defaults", () => {
  for (const [properties, parent, defaults, before, after] of [
    ["", 'fo:margin-top="6pt" fo:margin-bottom="5pt"', "", 6, 5],
    ['fo:text-align="left"', 'fo:margin-top="6pt"', "", 6, 0],
    ['fo:margin-top="0pt"', 'fo:margin-top="6pt" fo:margin-bottom="5pt"', "", 0, 0],
    ['fo:margin-bottom="0pt"', 'fo:margin-top="6pt"', "", 0, 0],
    ["", "", 'fo:margin-top="7pt" fo:margin-bottom="2pt"', 7, 2],
    ['fo:margin-bottom="5pt"', 'fo:margin-top="12pt"', 'fo:margin-top="7pt"', 7, 5],
    ['fo:margin-top="6pt"', 'fo:margin-bottom="12pt"', 'fo:margin-bottom="5pt"', 6, 5],
    ['fo:margin-top="0pt" fo:margin-bottom="0pt"', 'fo:margin-top="12pt"', 'fo:margin-top="7pt" fo:margin-bottom="2pt"', 0, 0]
  ] as const) {
    const parts = document(properties, {parent, defaults: `<style:default-style style:family="paragraph"><style:paragraph-properties ${defaults}/></style:default-style>`});
    assert.deepEqual(odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts))).map(b => [b.spaceBefore, b.spaceAfter]), [[before, after], [before, after], [before, after]]);
  }
});

it("sync ODT before spacing changes page capacity without losing text or carrying the top gap across overflow", () => {
  for (const [top, bottom, counts] of [[0, 0, [8, 8, 6]], [6, 0, [5, 6, 6, 5]], [12, 0, [4, 4, 4, 4, 4, 2]], [6, 5, [4, 5, 5, 5, 3]]] as const) {
    const pdf = convert(document(`fo:margin-top="${top}pt" fo:margin-bottom="${bottom}pt"`, {count: 22, height: 240}));
    assert.equal(pdf.pageCount, counts.length);
    let text = "";
    for (let i = 0; i < pdf.pageCount; i++) {
      const page = pdf.getPage(i), glyphs = page.evaluateDisplayList().glyphs;
      const baselines = [...new Set(glyphs.map(g => page.height - g.matrix[5]))];
      assert.equal(baselines.length, counts[i], `top=${top}, bottom=${bottom}, page=${i}`);
      assert.ok(Math.abs(baselines[0]! - 83.25 - (i === 0 ? top : 0)) < 0.0001);
      for (let j = 1; j < baselines.length; j++) assert.ok(Math.abs(baselines[j]! - baselines[j - 1]! - 13.8 - top - bottom) < 0.0001);
      assert.ok(baselines.at(-1)! < page.height - 54);
      text += glyphs.map(g => g.unicode).join("");
    }
    assert.equal(text, Array.from({length: 22}, (_, i) => `Line ${String(i + 1).padStart(2, "0")}.`).join(""));
  }
});

it("sync ODT bounds before lengths and inheritance without replacing source or existing output", () => {
  for (const value of ["NaNpt", "1e309pt", "-1pt", "14401pt", "9".repeat(65) + "pt"]) for (const inherited of [false, true]) {
    const parts = document(inherited ? 'fo:margin-bottom="0pt"' : `fo:margin-top="${value}"`, {defaults: inherited ? `<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-top="${value}"/></style:default-style>` : ""});
    const input = createStoredZipArchive(parts), original = input.slice(), previous = encode("previous PDF");
    const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 1, value);
    assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
  }
  const content = encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P" style:family="paragraph" style:parent-style-name="P"/></office:automatic-styles><office:body><office:text><text:p text:style-name="P">Cycle</text:p></office:text></office:body></office:document-content>`);
  assert.throws(() => odtPdfBlocks(content, new Map()), /inheritance cycle/);
});
