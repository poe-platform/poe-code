import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {odtPdfBlocks} from "./odt-blocks.js";

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const text = "One two three four five six seven eight nine ten. ".repeat(3).trimEnd();
const style = (name: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties ${properties}/></style:style>`;
function document({direct = "", named = "", defaults = "", following = ""} = {}) {
  return {
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("P1", direct, "Child")}</office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${text}</text:p>${following}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-right="120pt" ${defaults}/><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:color="#000000"/></style:default-style>${named}</office:styles><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-left="54pt" fo:margin-top="54pt" fo:margin-right="54pt" fo:margin-bottom="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`)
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
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, Arial 12pt.
// Baselines are points from page top; no reference converter runs in tests.
const recorded = [
  ["normal", [65.25, 79.05, 92.85]],
  ["100%", [65.25, 79.05, 92.85]],
  ["150%", [65.25, 85.95, 106.65]],
  ["200%", [65.25, 92.85, 120.45]],
  ["18pt", [68.4, 86.4, 104.4]],
  ["30pt", [78, 108, 138]]
] as const;
const lines = [
  "One two three four five six seven eight nine ten. One two three four five",
  "six seven eight nine ten. One two three four five six seven eight nine",
  "ten."
];
function check(pdf: PdfDocument, height: string) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(display.paths.length, 0);
  assert.equal(display.images.length, 0);
  const expected = recorded.find(row => row[0] === height)![1];
  const baselines = [...new Set(display.glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, expected.length);
  for (const [index, y] of expected.entries()) {
    const glyphs = display.glyphs.filter(glyph => glyph.baselineY === baselines[index]);
    assert.equal(glyphs.map(glyph => glyph.unicode).join("").trimEnd(), lines[index]);
    assert.ok(Math.abs(glyphs[0]!.matrix[4] - 54.1) < 0.001);
    assert.ok(Math.abs(page.height - glyphs[0]!.baselineY - y) < 0.001, `line ${index}: ${page.height - glyphs[0]!.baselineY} != ${y}`);
    assert.ok(glyphs.every(glyph => glyph.fontSize === 12 && glyph.fontName.split("+").at(-1) === "LiberationSans"));
  }
}
for (const [height] of recorded) it(`sync ODT matches recorded ${height} line height, origins and wrapping`, () => {
  check(convert(document({direct: `fo:line-height="${height}"`})), height);
});

for (const [name, options, expected] of [
  ["named inheritance", {named: style("Base", 'fo:line-height="150%"') + style("Child", "", "Base")}, "150%"],
  ["default inheritance", {defaults: 'fo:line-height="200%"'}, "200%"],
  ["named override", {defaults: 'fo:line-height="200%"', named: style("Child", 'fo:line-height="18pt"')}, "18pt"],
  ["direct override", {direct: 'fo:line-height="30pt"', named: style("Child", 'fo:line-height="150%"')}, "30pt"],
  ["direct normal reset", {direct: 'fo:line-height="normal"', named: style("Child", 'fo:line-height="30pt"'), defaults: 'fo:line-height="200%"'}, "normal"],
  ["direct zero reset", {direct: 'fo:line-height="0%"', named: style("Child", 'fo:line-height="30pt"'), defaults: 'fo:line-height="200%"'}, "normal"],
  ["named zero reset", {named: style("Child", 'fo:line-height="0%"'), defaults: 'fo:line-height="200%"'}, "normal"],
  ["default zero", {defaults: 'fo:line-height="0%"'}, "normal"],
  ["named normal reset", {named: style("Child", 'fo:line-height="normal"'), defaults: 'fo:line-height="200%"'}, "normal"],
  ["absent height", {}, "normal"],
  ["physical units", {direct: 'fo:line-height="0.25in"'}, "18pt"]
] as const) it(`sync ODT line height: ${name}`, () => {
  check(convert(document(options)), expected);
});

it("inherits line height independently of signed indents, alignment and paired vertical margins", () => {
  const parts = document({defaults: 'fo:line-height="200%" fo:margin-left="-12pt" fo:text-indent="-12pt" fo:text-align="center" fo:margin-bottom="4pt"',
    named: style("Child", 'fo:line-height="150%" fo:margin-right="-12pt" fo:margin-bottom="9pt"'),
    direct: 'fo:margin-top="3pt"', following: '<text:p>Default</text:p>'});
  const blocks = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
  assert.deepEqual(blocks.map(({lineSpacing, indent, alignment, spaceBefore, spaceAfter}) => ({lineSpacing, indent, alignment, spaceBefore, spaceAfter})), [
    {lineSpacing: {line: 360, rule: "auto"}, indent: {left: -12, firstLine: -12, right: -12}, alignment: "center", spaceBefore: 3, spaceAfter: 4},
    {lineSpacing: {line: 480, rule: "auto"}, indent: {left: -12, firstLine: -12, right: 120}, alignment: "center", spaceBefore: 0, spaceAfter: 4}
  ]);
});

for (const [height, line] of [["1%", 120], ["49%", 120], ["50%", 120], ["51%", 123], ["0%", 240]] as const)
it(`sync ODT clamps only positive percentages below 50%: ${height}`, () => {
  const parts = document({direct: `fo:line-height="${height}"`});
  const blocks = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
  assert.deepEqual(blocks[0]!.lineSpacing, {line, rule: "auto"});
});

it("keeps integer-percent precision and leaves minimum and added leading separate", () => {
  const parts = document({direct: 'fo:line-height="101%" style:line-height-at-least="30pt" style:line-spacing="9pt"',
    following: '<text:p>Unstyled</text:p>'});
  const blocks = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
  assert.deepEqual(blocks.map(block => block.lineSpacing), [{line: 243, rule: "auto"}, undefined]);
});

for (const [name, options, diagnostic] of [
  ["zero exact", {direct: 'fo:line-height="0pt"'}, "Invalid ODT line height"],
  ["negative", {direct: 'fo:line-height="-18pt"'}, "Invalid ODT line height"],
  ["nonfinite", {direct: 'fo:line-height="Infinity%"'}, "Invalid ODT line height"],
  ["overflow", {direct: 'fo:line-height="1000000000%"'}, "Invalid ODT line height"],
  ["invalid length", {direct: 'fo:line-height="bad"'}, "Invalid ODT length"],
  ["overlong", {direct: `fo:line-height="${"1".repeat(65)}%"`}, "Invalid ODT line height"],
  ["inheritance cycle", {named: style("Child", 'fo:line-height="150%"', "Base") + style("Base", "", "Child")}, "inheritance cycle"]
] as const) it(`sync ODT line height preserves source and previous output on ${name}`, () => {
  const input = createStoredZipArchive(document(options)), original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(diagnostic), result.stderr);
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});
