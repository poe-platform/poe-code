import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Bold is line thickness, not font weight. Single/auto and bold have the same
// physical glyph origins; their stroke geometry is a separate comparison.
// Automatic styles still complete portions at effective strike transitions;
// unlike named styles they do not need a retained character-style hint.
const reference = [
  {family: "Arial", size: 18, font: "LiberationSans", y: 70.9, x: [54.1, 66.1, 78.088, 91.1]},
  {family: "Times New Roman", size: 12, font: "LiberationSerif", y: 65.2, x: [54.1, 62.75, 70.742, 78.75]},
  {family: "Courier New", size: 18, font: "LiberationMono", y: 69, x: [54.1, 64.9, 75.7, 86.5]}
];
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
for (const sample of reference) for (const width of ["none", "auto", "bold"]) for (const named of width === "bold" ? [true, false] : [true])
it(`retains recorded physical glyph origins at ODT ${width} strike boundaries (${sample.family}, ${named ? "named" : "automatic"})`, async () => {
  const properties = width === "none" ? "" : `style:text-line-through-style="solid" style:text-line-through-type="single" style:text-line-through-width="${width}"`;
  const mark = `<style:style style:name="Mark" style:family="text"><style:text-properties ${properties}/></style:style>`;
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles>${named ? "" : mark}</office:automatic-styles><office:body><office:text><text:p>A<text:span text:style-name="Mark">BC</text:span>D</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-family="${sample.family}" fo:font-size="${sample.size}pt" fo:color="#3466A3"/></style:default-style>${named ? mark : ""}</office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "ABCD");
    for (const [index, glyph] of display.glyphs.entries()) {
      assert.equal(glyph.fontName, sample.font);
      assert.equal(glyph.fontSize, sample.size);
      assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
      // Plain raster controls agree despite subpixel PDF-coordinate differences.
      if (width !== "none") assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001,
        `${glyph.unicode}: ${glyph.matrix[4]}, expected ${sample.x[index]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.y) < 0.0001);
    }
  } finally {await fs.destroy();}
});
