import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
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
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Line origins and
// baselines rounded to 0.0001pt; no reference converter runs in tests.
const recorded = [
  {
    "margin": 0,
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
    "margin": 36,
    "lines": [
      {
        "text": "One two three four five six seven eight nine ten. One two three four five six seven eight",
        "x": 90.1,
        "y": 65.25
      },
      {
        "text": "nine ten. One two three four five six seven eight nine ten. One two three four five six",
        "x": 90.1,
        "y": 79.05
      },
      {
        "text": "seven eight nine ten. One two three four five six seven eight nine ten.",
        "x": 90.1,
        "y": 92.85
      }
    ]
  },
  {
    "margin": -12,
    "lines": [
      {
        "text": "One two three four five six seven eight nine ten. One two three four five six seven eight nine ten.",
        "x": 42.1,
        "y": 65.25
      },
      {
        "text": "One two three four five six seven eight nine ten. One two three four five six seven eight nine ten.",
        "x": 42.1,
        "y": 79.05
      },
      {
        "text": "One two three four five six seven eight nine ten.",
        "x": 42.1,
        "y": 92.85
      }
    ]
  }
];
function check(pdf: PdfDocument, margin: number, following = false) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(display.paths.length, 0);
  assert.equal(display.images.length, 0);
  const lines = recorded.find(row => row.margin === margin)!.lines;
  const expected = [...lines, ...(following ? recorded[0]!.lines.map(line => ({...line, y: line.y + 41.4})) : [])];
  const baselines = [...new Set(display.glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, expected.length);
  for (const [index, line] of expected.entries()) {
    const glyphs = display.glyphs.filter(glyph => glyph.baselineY === baselines[index]);
    // Unpainted terminal blanks are independent of paragraph margins.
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
for (const {margin} of recorded) it(`sync ODT matches recorded ${margin}pt left-margin origins and wrapping`, () => {
  check(convert(document({direct: `fo:margin-left="${margin}pt" fo:margin-right="0pt" fo:text-align="left" fo:text-indent="0pt"`})), margin);
});

// Inheritance and resets use the recorded direct forms as controls.
for (const [name, options, expected] of [
  ["named inheritance", {named: style("Base", 'fo:margin-left="36pt"') + style("Child", "", "Base")}, 36],
  ["default inheritance", {defaults: 'fo:margin-left="-12pt"'}, -12],
  ["named override", {defaults: 'fo:margin-left="36pt"', named: style("Child", 'fo:margin-left="-12pt"')}, -12],
  ["direct zero reset", {direct: 'fo:margin-left="0pt"', named: style("Child", 'fo:margin-left="36pt"'), defaults: 'fo:margin-left="-12pt"'}, 0],
  ["named zero reset", {named: style("Child", 'fo:margin-left="0pt"'), defaults: 'fo:margin-left="36pt"'}, 0],
  ["default zero", {defaults: 'fo:margin-left="0pt"'}, 0],
  ["absent margin", {}, 0],
  ["authored page margin", {pageLeft: "90pt", direct: 'fo:margin-left="-36pt"'}, 0]
] as const) it(`sync ODT left margin: ${name}`, () => {
  check(convert(document(options)), expected);
});

it("does not carry a left margin into the following unstyled paragraph", () => {
  check(convert(document({direct: 'fo:margin-left="36pt"', following: `<text:p>${text}</text:p>`})), 36, true);
});

it("inherits left margins independently of alignment and signed right margins", () => {
  const parts = document({defaults: 'fo:margin-left="36pt" fo:margin-right="72pt" fo:text-align="center"',
    named: style("Child", 'fo:margin-right="-12pt"') + style("Zero", 'fo:margin-left="0pt" fo:text-align="left"', "Child") + style("RightZero", 'fo:margin-right="0pt"', "Child"),
    following: '<text:p text:style-name="Zero">Reset left</text:p><text:p text:style-name="RightZero">Reset right</text:p>'});
  const blocks = odtPdfBlocks(parts["content.xml"], new Map(Object.entries(parts)));
  assert.deepEqual(blocks.map(block => [block.alignment, block.indent]), [
    ["center", {left: 36, firstLine: 0, right: -12}],
    [undefined, {left: 0, firstLine: 0, right: -12}],
    ["center", {left: 36, firstLine: 0, right: 0}]
  ]);
});

it("keeps the command path as the recorded signed-left-margin control", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = createStoredZipArchive(document({direct: 'fo:margin-left="-12pt"'}));
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    check(PdfDocument.load(await readFuseFile(fs, "/input.pdf")), -12);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await fs.destroy();}
});

for (const [name, options, diagnostic] of [
  ["no text width", {direct: 'fo:margin-left="504pt"'}, "no text width"],
  ["invalid length", {direct: 'fo:margin-left="bad"'}, "Invalid ODT length"],
  ["overlong length", {direct: `fo:margin-left="${"1".repeat(65)}pt"`}, "Invalid ODT length"],
  ["inheritance cycle", {named: style("Child", 'fo:margin-left="36pt"', "Base") + style("Base", 'fo:margin-left="-12pt"', "Child")}, "inheritance cycle"]
] as const) it(`sync ODT left margin preserves source and previous output on ${name}`, () => {
  const input = createStoredZipArchive(document(options)), original = input.slice(), previous = encode("previous PDF");
  const files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(diagnostic), result.stderr);
  assert.deepEqual([...files], [["/input.odt", original], ["/input.pdf", previous]]);
});
