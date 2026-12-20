import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {odtPdfBlocks} from "./odt-blocks.js";

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const text = "One two three four five six seven eight nine ten. ".repeat(5);
const style = (name: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties ${properties}/></style:style>`;
function document({direct = "", named = "", defaults = "", following = ""} = {}) {
  return {
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("P1", direct, "Child")}</office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${text}</text:p>${following}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties ${defaults}/><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:color="#000000"/></style:default-style>${named}</office:styles><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin-left="0.75in" fo:margin-top="0.75in" fo:margin-right="0.75in" fo:margin-bottom="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`)
  };
}
function convert(parts: ReturnType<typeof document>) {
  const input = createStoredZipArchive(parts), original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
  assert.notEqual(files.get("/input.pdf"), previous);
  return PdfDocument.load(files.get("/input.pdf")!);
}

// Recorded actual Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Float32 inspector
// origins rounded to 0.0001pt; tests never invoke a reference converter.
const recorded: {alignment: string; lines: {text: string; y: number; x: number[]}[]}[] = JSON.parse(readFileSync(new URL("./fixtures/odt-sync-alignment/wasm.json", import.meta.url), "utf8"));
function check(pdf: PdfDocument, alignment: string, following = false) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(display.paths.length, 0);
  assert.equal(display.images.length, 0);
  const lines = recorded.find(row => row.alignment === alignment)!.lines;
  const expected = [...lines, ...(following ? recorded[0]!.lines.map(line => ({...line, y: line.y + 41.4})) : [])];
  const baselines = [...new Set(display.glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, expected.length);
  for (const [lineIndex, line] of expected.entries()) {
    const glyphs = display.glyphs.filter(glyph => glyph.baselineY === baselines[lineIndex]);
    // PDF producers may omit unpainted trailing blanks. Check all visible
    // characters and their origins without changing terminal-space semantics.
    assert.equal(glyphs.map(glyph => glyph.unicode).join("").trimEnd(), line.text.trimEnd());
    for (const [index, character] of [...line.text.trimEnd()].entries()) {
      const glyph = glyphs[index]!;
      assert.equal(glyph.unicode, character);
      assert.ok(Math.abs(glyph.matrix[4] - line.x[index]!) < 0.001, `line ${lineIndex} glyph ${index}: X ${glyph.matrix[4]} != ${line.x[index]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - line.y) < 0.001);
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  }
}
for (const {alignment} of recorded) it(`sync ODT imports recorded ordinary ${alignment} alignment`, () => {
  check(convert(document({direct: `fo:text-align="${alignment}" fo:margin-right="0pt"`})), alignment);
});

// Style variants must render like the recorded direct forms. These variants
// are inheritance/reset controls, not additional independent oracle captures.
for (const [name, options, expected] of [
  ["named inheritance", {named: style("Base", 'fo:text-align="center"') + style("Child", "", "Base")}, "center"],
  ["default inheritance", {defaults: 'fo:text-align="right"'}, "right"],
  ["named override", {defaults: 'fo:text-align="right"', named: style("Child", 'fo:text-align="justify"')}, "justify"],
  ["direct left reset", {direct: 'fo:text-align="left"', named: style("Child", 'fo:text-align="center"'), defaults: 'fo:text-align="right"'}, "left"],
  ["named left reset", {named: style("Child", 'fo:text-align="left"'), defaults: 'fo:text-align="justify"'}, "left"],
  ["default left", {defaults: 'fo:text-align="left"'}, "left"],
  ["absent alignment", {}, "left"],
  ["independent margin reset", {direct: 'fo:margin-right="0pt"', named: style("Child", 'fo:text-align="justify" fo:margin-right="72pt"')}, "justify"]
] as const) it(`sync ODT ordinary alignment: ${name}`, () => {
  check(convert(document(options)), expected);
});

it("does not carry centered alignment into the next unstyled paragraph", () => {
  check(convert(document({direct: 'fo:text-align="center"', following: `<text:p>${text}</text:p>`})), "center", true);
});

it("imports alignment independently of signed right margins and explicit zero resets", () => {
  const parts = document({named: style("Child", 'fo:text-align="right" fo:margin-right="-12pt"') + style("Zero", 'fo:text-align="left" fo:margin-right="0pt"', "Child"), following: `<text:p text:style-name="Zero">${text}</text:p>`});
  const blocks = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
  assert.deepEqual(blocks.map(block => [block.alignment, block.indent]), [
    ["right", {left: 0, firstLine: 0, right: -12}], [undefined, {left: 0, firstLine: 0, right: 0}]
  ]);
});

it("bounds aligned style cycles and preserves the previous synchronous output", () => {
  const input = createStoredZipArchive(document({named: style("Child", 'fo:text-align="center"', "Base") + style("Base", 'fo:text-align="right"', "Child")}));
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("inheritance cycle"), result.stderr);
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});
