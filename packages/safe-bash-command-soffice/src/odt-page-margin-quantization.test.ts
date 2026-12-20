import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const text = "BeforeAfter AVATAR MiWi 0123";
function document(side: string, margin: string) {
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P1" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:text-align="left"/></style:style><style:style style:name="T1" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P1"><text:span text:style-name="T1">${text}</text:span></text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="72pt" fo:margin-${side}="${margin}"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`)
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

// Recorded actual Matbee converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 WASM. These are glyph origins, including top-margin
// differences that rasterize identically at 144/288/576 DPI. No live oracle.
const recorded = [
  ["left", "72pt", 72.0999984741211, 83.25],
  ["left", "72.01pt", 72.0999984741211, 83.25],
  ["left", "72.02pt", 72.1500015258789, 83.25],
  ["left", "72.03pt", 72.1500015258789, 83.25],
  ["left", "72.04pt", 72.1500015258789, 83.25],
  ["left", "25.4070555556mm", 72.1500015258789, 83.25],
  ["left", "25.41mm", 72.1500015258789, 83.25],
  ["top", "72.02pt", 72.0999984741211, 83.29998779296875],
  ["top", "72.04pt", 72.0999984741211, 83.29998779296875],
  ["top", "25.41mm", 72.0999984741211, 83.29998779296875]
] as const;
for (const route of ["command", "sync"] as const)
it(`ODT ${route} imports body margins through MM100 and Writer twips`, async () => {
  const control = (await convert(document("left", "72pt"), route)).getPage(0).evaluateDisplayList().glyphs;
  for (const [side, margin, x, y] of recorded) {
    const pdf = await convert(document(side, margin), route), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), text);
    assert.equal(display.paths.length, 0); assert.equal(display.images.length, 0);
    const first = display.glyphs[0]!;
    // The recorded inspector uses float32 coordinates; tolerance is below 0.001pt.
    assert.ok(Math.abs(first.matrix[4] - x) < 0.0001, `${side} ${margin}: X ${first.matrix[4]} != ${x}`);
    assert.ok(Math.abs(page.height - first.baselineY - y) < 0.0001, `${side} ${margin}: Y ${page.height - first.baselineY} != ${y}`);
    for (const [index, glyph] of display.glyphs.entries()) {
      const original = control[index]!;
      assert.ok(Math.abs((glyph.matrix[4] - first.matrix[4]) - (original.matrix[4] - control[0]!.matrix[4])) < 0.000001);
      assert.equal(glyph.baselineY, first.baselineY);
      assert.ok(Math.abs(glyph.advanceWidth - original.advanceWidth) < 0.000001);
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
  }
});
