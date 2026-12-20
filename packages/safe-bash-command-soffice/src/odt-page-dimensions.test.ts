import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(width: string, height: string, margin = "72pt") {
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P1" style:family="paragraph" style:parent-style-name="Parent"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:text-align="left"/></style:style><style:style style:name="T1" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P1"><text:span text:style-name="T1">Before</text:span></text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/></office:styles><office:automatic-styles><style:page-layout style:name="Unused"><style:page-layout-properties fo:page-width="900pt" fo:page-height="1000pt" fo:margin="144pt"/></style:page-layout><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="${width}" fo:page-height="${height}" fo:margin="${margin}"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Other" style:page-layout-name="Unused"/><style:master-page style:name="Selected" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), args = ["--convert-to", "pdf", "/input.odt"];
  if (route === "sync") {
    const files = new Map([["/input.odt", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.000001, `${actual} != ${expected}`);

// Recorded actual @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 WASM:
// 612pt-wide pages, 72pt margins, Arial 12pt "Before". MediaBox values below
// come from PDF numbers, not float32 page inspection. Common content rectangles
// matched at 144/288/576 DPI. No live reference renderer runs in these tests.
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// PageMasterStyleMap.cxx maps width/height to XML_TYPE_MEASURE; xmlbahdl.cxx
// imports sal_Int32 via the MM100 converter. Only page dimensions are rounded.
const recorded = [[420, 420.0094488188976], [421, 421.0015748031496], [504, 504], [168, 168.00944881889762]] as const;
const origins = [72.1, 80.092, 86.764, 90.088, 96.76, 100.756];
for (const route of ["command", "sync"] as const) {
  for (const [height, expected] of recorded) it(`ODT ${route} imports the recorded ${height}pt page in hundredths of a millimetre`, async () => {
    const pdf = await convert(document("612pt", `${height}pt`), route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    near(page.width, 612); near(page.height, expected);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Before");
    assert.equal(display.paths.length, 0); assert.equal(display.images.length, 0);
    for (const [index, glyph] of display.glyphs.entries()) {
      near(glyph.matrix[4], origins[index]!);
      near(page.height - glyph.baselineY, 83.25);
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  });

  // Equivalent-unit and width controls derived from the recorded dimensions;
  // these are not additional live-oracle observations.
  for (const [width, height] of [["420pt", "421pt"], ["35pc", "35.08333333333333pc"],
    ["5.833333333333333in", "5.847222222222222in"], ["14.816666666666666cm", "14.851944444444444cm"],
    ["148.16666666666666mm", "148.51944444444445mm"]] as const)
  it(`ODT ${route} quantizes selected ${width} by ${height} dimensions without rounding margins`, async () => {
    const pdf = await convert(document(width, height, "72.1pt"), route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    near(page.width, 420.0094488188976); near(page.height, 421.0015748031496);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Before");
    for (const [index, glyph] of glyphs.entries()) {
      near(glyph.matrix[4], origins[index]! + 0.1);
      near(page.height - glyph.baselineY, 83.35);
      assert.equal(glyph.fontSize, 12);
    }
  });

  it(`ODT ${route} retains imported dimensions between adjacent twips`, async () => {
    const pdf = await convert(document("148.18mm", "148.53mm"), route);
    const page = pdf.getPage(0);
    near(page.width, 420.0377952755905); near(page.height, 421.0299212598425);
    assert.equal(pdf.pageCount, 1);
    assert.equal(page.evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "Before");
  });
}
