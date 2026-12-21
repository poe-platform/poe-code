import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCliSync} from "./index.js";
import {odtPdfBlocks} from "./odt-blocks.js";

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const text = "One two three four five six seven eight nine ten. ".repeat(5);
const style = (name: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties ${properties}/></style:style>`;
function document({direct = "", named = "", defaults = "", following = "", pageLeft = "54pt"} = {}) {
  return {
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("P1", direct, "Child")}</office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${text}</text:p>${following}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties ${defaults}/><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:color="#000000"/></style:default-style>${named}</office:styles><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-left="${pageLeft}" fo:margin-top="54pt" fo:margin-right="54pt" fo:margin-bottom="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`)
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
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Origins and
// baselines rounded to 0.0001pt; no reference converter runs in tests.
const recorded = [
  {
    "indent": 0,
    "lines": [
      {
        "text": "One two three four five six seven eight nine ten. One two three four five six seven eight nine",
        "x": 54.1,
        "y": 65.25
      },
      {
        "text": "ten. One two three four five six seven eight nine ten. One two three four five six seven eight",
        "x": 54.1,
        "y": 79.05
      },
      {
        "text": "nine ten. One two three four five six seven eight nine ten.",
        "x": 54.1,
        "y": 92.85
      }
    ]
  },
  {
    "indent": 36,
    "lines": [
      {
        "text": "One two three four five six seven eight nine ten. One two three four five six seven eight",
        "x": 90.1,
        "y": 65.25
      },
      {
        "text": "nine ten. One two three four five six seven eight nine ten. One two three four five six seven",
        "x": 54.1,
        "y": 79.05
      },
      {
        "text": "eight nine ten. One two three four five six seven eight nine ten.",
        "x": 54.1,
        "y": 92.85
      }
    ]
  },
  {
    "indent": -12,
    "lines": [
      {
        "text": "One two three four five six seven eight nine ten. One two three four five six seven eight nine ten.",
        "x": 42.1,
        "y": 65.25
      },
      {
        "text": "One two three four five six seven eight nine ten. One two three four five six seven eight nine",
        "x": 54.1,
        "y": 79.05
      },
      {
        "text": "ten. One two three four five six seven eight nine ten.",
        "x": 54.1,
        "y": 92.85
      }
    ]
  }
];
function check(pdf: PdfDocument, indent: number, following = false) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(display.paths.length, 0);
  assert.equal(display.images.length, 0);
  const lines = recorded.find(row => row.indent === indent)!.lines;
  const expected = [...lines, ...(following ? recorded[0]!.lines.map(line => ({...line, y: line.y + 41.4})) : [])];
  const baselines = [...new Set(display.glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, expected.length);
  for (const [index, line] of expected.entries()) {
    const glyphs = display.glyphs.filter(glyph => glyph.baselineY === baselines[index]);
    // Unpainted terminal blanks are independent of first-line indentation.
    assert.equal(glyphs.map(glyph => glyph.unicode).join("").trimEnd(), line.text);
    assert.ok(Math.abs(glyphs[0]!.matrix[4] - line.x) < 0.001, `line ${index} X: ${glyphs[0]!.matrix[4]} != ${line.x}`);
    assert.ok(Math.abs(page.height - glyphs[0]!.baselineY - line.y) < 0.001);
    for (const glyph of glyphs) {
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  }
}
for (const {indent} of recorded) it(`sync ODT matches recorded ${indent}pt first-line origins and wrapping`, () => {
  check(convert(document({direct: `fo:text-indent="${indent}pt" fo:margin-left="0pt" fo:margin-right="0pt" fo:text-align="left"`})), indent);
});

for (const [name, options, expected] of [
  ["named inheritance", {named: style("Base", 'fo:text-indent="36pt"') + style("Child", "", "Base")}, 36],
  ["default inheritance", {defaults: 'fo:text-indent="-12pt"'}, -12],
  ["named override", {defaults: 'fo:text-indent="36pt"', named: style("Child", 'fo:text-indent="-12pt"')}, -12],
  ["direct zero reset", {direct: 'fo:text-indent="0pt"', named: style("Child", 'fo:text-indent="36pt"'), defaults: 'fo:text-indent="-12pt"'}, 0],
  ["named zero reset", {named: style("Child", 'fo:text-indent="0pt"'), defaults: 'fo:text-indent="36pt"'}, 0],
  ["default zero", {defaults: 'fo:text-indent="0pt"'}, 0],
  ["absent indent", {}, 0],
  ["signed physical units", {direct: 'fo:text-indent="-1pc"'}, -12],
  ["authored page margin", {pageLeft: "90pt", direct: 'fo:margin-left="-36pt" fo:text-indent="36pt"'}, 36]
] as const) it(`sync ODT first-line indent: ${name}`, () => {
  check(convert(document(options)), expected);
});

it("does not carry first-line indentation into the following unstyled paragraph", () => {
  check(convert(document({direct: 'fo:text-indent="36pt"', following: `<text:p>${text}</text:p>`})), 36, true);
});

it("inherits and resets first-line indentation independently of margins and alignment", () => {
  const parts = document({defaults: 'fo:margin-left="36pt" fo:margin-right="72pt" fo:text-align="center" fo:text-indent="36pt"',
    named: style("Child", 'fo:margin-right="-12pt" fo:text-indent="-12pt"') + style("Zero", 'fo:text-indent="0pt"', "Child") + style("MarginZero", 'fo:margin-left="0pt" fo:margin-right="0pt" fo:text-align="left"', "Child"),
    following: '<text:p text:style-name="Zero">Reset first</text:p><text:p text:style-name="MarginZero">Reset margins</text:p>'});
  const blocks = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
  assert.deepEqual(blocks.map(block => [block.alignment, block.indent]), [
    ["center", {left: 36, firstLine: -12, right: -12}],
    ["center", {left: 36, firstLine: 0, right: -12}],
    [undefined, {left: 0, firstLine: -12, right: 0}]
  ]);
});

for (const [name, options, diagnostic] of [
  ["no first-line width", {direct: 'fo:text-indent="504pt"'}, "no text width"],
  ["no width with margins", {direct: 'fo:margin-left="36pt" fo:margin-right="72pt" fo:text-indent="396pt"'}, "no text width"],
  ["invalid length", {direct: 'fo:text-indent="bad"'}, "Invalid ODT length"],
  ["nonfinite length", {direct: 'fo:text-indent="NaNpt"'}, "Invalid ODT length"],
  ["overlong length", {direct: `fo:text-indent="${"1".repeat(65)}pt"`}, "Invalid ODT length"],
  ["inheritance cycle", {named: style("Child", 'fo:text-indent="36pt"', "Base") + style("Base", 'fo:text-indent="-12pt"', "Child")}, "inheritance cycle"]
] as const) it(`sync ODT first-line indent preserves source and previous output on ${name}`, () => {
  const input = createStoredZipArchive(document(options)), original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(diagnostic), result.stderr);
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});
