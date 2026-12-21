import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCliSync} from "./index.js";
import recorded from "./fixtures/odt-justified-advances/sync-times-wasm.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const text = "One two three four five six seven eight nine ten. ".repeat(2).trimEnd();
function document(size: number, alignment: string, width = 204) {
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P1" style:family="paragraph" style:master-page-name="Standard"><style:paragraph-properties fo:margin-right="${504 - width}pt" fo:text-align="${alignment}"/><style:text-properties fo:font-family="Times New Roman" fo:font-size="${size}pt" fo:color="#000000"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${text}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`)
  });
}
function convert(input: Uint8Array) {
  const original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  assert.notEqual(files.get("/input.pdf"), previous);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [612, 792]);
  return pdf.getPage(0).evaluateDisplayList().glyphs;
}

// Actual Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compact recorded origins;
// no live reference converter. Both ordinary final lines are included.
for (const expected of recorded) it(`sync Times ${expected.size}pt ${expected.alignment} matches recorded WASM glyphs`, () => {
  const glyphs = convert(document(expected.size, expected.alignment));
  const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, expected.lines.length);
  for (const [index, line] of expected.lines.entries()) {
    const actual = glyphs.filter(glyph => glyph.baselineY === baselines[index]);
    assert.equal(actual.map(glyph => glyph.unicode).join(""), line.text);
    for (const [i, glyph] of actual.entries()) {
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSerif");
      assert.equal(glyph.fontSize, expected.size);
      assert.ok(Math.abs(glyph.baselineY - (792 - line.y)) < 0.001);
      assert.ok(Math.abs(glyph.matrix[4] - line.x[i]!) < 0.001,
        `line ${index + 1} glyph ${i} (${glyph.unicode}): ${glyph.matrix[4]} != ${line.x[i]}`);
    }
  }
});

// Moving the budget by a common font/PDF and twip grid step per gap
// preserves first-line fitting. This is an arithmetic invariant, not a
// separate WASM recording.
for (const expected of recorded.filter(row => row.alignment === "justify")) for (const direction of [-1, 1])
it(`sync Times ${expected.size}pt keeps both spacing grids at width direction ${direction}`, () => {
  const line = expected.lines[0]!, step = direction * expected.size / 20;
  const glyphs = convert(document(expected.size, "justify", 204 + (line.text.split(" ").length - 1) * step));
  const first = glyphs.filter(glyph => glyph.baselineY === glyphs[0]!.baselineY);
  assert.equal(first.map(glyph => glyph.unicode).join(""), line.text);
  let spaces = 0;
  for (const [index, glyph] of first.entries()) {
    if (glyph.unicode === " ") {spaces++; continue;}
    assert.ok(Math.abs(glyph.matrix[4] - line.x[index]! - spaces * step) < 0.001);
  }
});
