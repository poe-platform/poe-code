import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCliSync} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const text = "One two three four five six seven eight nine ten. ".repeat(5);
const style = (name: string, margin?: string, parent = "") => `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties${margin === undefined ? "" : ` fo:margin-right="${margin}"`}/></style:style>`;
function document(margin?: string, named = "", parent = "", following = false) {
  const defaults = named.includes("<style:default-style") ? "" : '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:color="#000000"/></style:default-style>';
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("P1", margin, parent)}</office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${text}</text:p>${following ? `<text:p text:style-name="Zero">${text}</text:p>` : ""}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${defaults}${named}${style("Zero", "0pt")}</office:styles><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin-left="0.75in" fo:margin-top="0.75in" fo:margin-right="0.75in" fo:margin-bottom="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`)
  });
}
function convert(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  return PdfDocument.load(files.get("/input.pdf")!);
}

// Recorded actual Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Every glyph origin
// is rounded to 0.0001pt from the recorded float32 inspector. No live oracle.
const recorded: {margin: number; lines: {text: string; y: number; x: number[]}[]}[] = JSON.parse(readFileSync(new URL("./fixtures/odt-sync-right-margin/wasm.json", import.meta.url), "utf8"));
function check(pdf: PdfDocument, margin: number, following = false) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(display.paths.length, 0);
  assert.equal(display.images.length, 0);
  const lines = recorded.find(row => row.margin === margin)!.lines;
  const expected = [...lines, ...(following ? recorded[0]!.lines.map(line => ({...line, y: line.y + lines.length * 13.8})) : [])];
  const baselines = [...new Set(display.glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, expected.length);
  for (const [lineIndex, line] of expected.entries()) {
    const glyphs = display.glyphs.filter(glyph => glyph.baselineY === baselines[lineIndex]);
    // PDF producers can omit unpainted trailing spaces. Compare each line's
    // visible text and every origin through its final painted character.
    assert.equal(glyphs.map(glyph => glyph.unicode).join("").trimEnd(), line.text.trimEnd());
    for (const [index, character] of [...line.text.trimEnd()].entries()) {
      const glyph = glyphs[index]!;
      assert.equal(glyph.unicode, character);
      assert.ok(Math.abs(glyph.matrix[4] - line.x[index]!) < 0.001, `glyph ${index}: X ${glyph.matrix[4]} != ${line.x[index]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - line.y) < 0.001, `glyph ${index}: baseline`);
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  }
}
for (const {margin} of recorded) it(`synchronous ODT preserves the recorded ${margin}pt right margin`, () => {
  check(convert(document(`${margin}pt`)), margin);
});

for (const [name, margin, named, parent, expected] of [
  ["named parent", undefined, style("Base", "72pt") + style("Child", undefined, "Base"), "Child", 72],
  ["signed named parent", undefined, style("Base", "-12pt"), "Base", -12],
  ["explicit zero reset", "0pt", style("Base", "300pt"), "Base", 0],
  ["default inheritance", undefined, '<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-right="72pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:default-style>', "", 72],
  ["named zero reset", undefined, '<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-right="300pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:default-style>' + style("Base", "0pt"), "Base", 0],
  ["absent margin", undefined, "", "", 0],
  ["signed units", "+1in", "", "", 72]
] as const) it(`synchronous ODT right margin: ${name}`, () => {
  check(convert(document(margin, named, parent)), expected);
});

it("keeps the following unindented paragraph and page margins unchanged", () => {
  check(convert(document("300pt", "", "", true)), 300, true);
});

for (const margin of ["invalid", "1e999pt", "504pt", "600pt"]) it(`rejects ${margin} without publishing partial synchronous output`, () => {
  const input = document(margin), previous = encode("existing output"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const original = input.slice();
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.equal(files.get("/input.pdf"), previous);
});

it("bounds cyclic paragraph style inheritance", () => {
  const input = document(undefined, style("Base", "72pt", "Child") + style("Child", undefined, "Base"), "Child");
  const files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("inheritance cycle"));
  assert.deepEqual([...files.keys()], ["/input.odt"]);
});
