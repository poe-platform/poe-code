import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
// Drawing and inherited colors from LibreOffice desktop/qa/data/sheet_with_image.ods.
function fixture(display = "always", print = true): Uint8Array {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>
      <style:default-style style:family="graphic"><style:graphic-properties svg:stroke-color="#3465a4" draw:fill-color="#729fcf"/></style:default-style>
      <style:style style:name="parent" style:family="graphic"><style:graphic-properties style:print-content="${print}"/></style:style>
      <draw:gradient draw:name="green" draw:style="linear" draw:start-color="#94bd5e" draw:end-color="#5c8526" draw:start-intensity="100%" draw:end-intensity="100%" draw:angle="600" draw:border="0%"/>
    </office:styles><office:automatic-styles><style:page-layout style:name="page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="36pt"/></style:page-layout></office:automatic-styles>
    <office:master-styles><style:master-page style:name="Default" style:page-layout-name="page"/></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>
      <style:style style:name="sheet" style:family="table" style:master-page-name="Default"/>
      <style:style style:name="gr1" style:family="graphic" style:parent-style-name="parent"><style:graphic-properties draw:fill="gradient" draw:fill-gradient-name="green"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1" table:style-name="sheet">
      <table:shapes><draw:ellipse draw:style-name="gr1" draw:display="${display}" svg:width="62.42pt" svg:height="56.49pt" svg:x="0pt" svg:y="27.1pt"/></table:shapes>
      <table:table-row><table:table-cell office:value-type="string"><text:p>Retained cell</text:p></table:table-cell></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`)
  });
}

for (const [display, print, visible] of [["always", true, true], ["printer", true, true], ["screen", true, false], ["none", true, false], ["always", false, false]] as const) {
  it(`prints ODS ellipses with inherited gradient and outline (display=${display}, print=${print})`, async () => {
    const input = fixture(display, print);
    let reference: Uint8Array | undefined;
    for (const route of ["bytes", "retained"]) {
      const files = new Map([["/input.ods", input]]), filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/input.ods", input);
      const retained = filesystem;
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
      let stderr = "";
      const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
        filesystem:retained, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "bytes" ? files.get("/out/input.pdf")! : await readFuseFile(filesystem, "/out/input.pdf");
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      assert.ok(pdf.extractText().includes("Retained cell"));
      const images = pdf.getPage(0).evaluateDisplayList().images;
      assert.equal(images.length, visible ? 1 : 0, "printable ellipse must be painted");
      if (visible) {
        const picture = images[0]!;
        // The 0.75pt outline is clipped at the sheet origin; the shared painter adds its cell inset.
        const expected = [62.795, 0, 0, 57.24, 38.5, 671.535];
        picture.matrix.forEach((n, i) => assert.ok(Math.abs(n - expected[i]!) < 0.01, `position/size ${picture.matrix}`));
        const pixels = picture.decodedRgba!;
        const sample = (x: number, y: number) => Array.from(pixels.slice((Math.floor(y * picture.height) * picture.width + Math.floor(x * picture.width)) * 4, (Math.floor(y * picture.height) * picture.width + Math.floor(x * picture.width)) * 4 + 4));
        assert.equal(sample(0, 0)[3], 0, "corners remain transparent");
        const left = sample(0.25, 0.5), right = sample(0.75, 0.5);
        assert.ok(left[1]! > left[0]! && left[0]! > left[2]!, "green gradient fill");
        assert.ok(left[0]! > right[0]! + 10, "60-degree gradient runs from light left to dark right");
        assert.ok(Array.from({ length: picture.width * picture.height }, (_, i) => i * 4).some(i =>
          pixels[i + 2]! > pixels[i + 1]! + 25 && pixels[i + 1]! > pixels[i]! + 20 && pixels[i + 3]! > 100), "inherited blue outline");
      }
      assert.deepEqual(await readFuseFile(filesystem, "/input.ods"), input, "source drawing records remain untouched");
      if (reference) assert.deepEqual(output, reference, "both command routes render identically");
      reference = output;
    }
  });
}

it("preserves positioned ODS shapes in HTML", async () => {
  const input = fixture(), files = new Map([["/input.ods", input]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const html = new TextDecoder().decode(files.get("/input.html"));
  assert.ok(html.includes("Retained cell"));
  assert.ok(html.includes('src="data:image/png;base64,'));
  assert.ok(html.includes("left:0pt;top:26.725pt;width:62.795pt;height:57.24pt"), html.slice(-250));
});

it("uses screen visibility for HTML drawings independently of print visibility", async () => {
  for (const [display, visible] of [["screen", true], ["printer", false], ["none", false]] as const) {
    const files = new Map([["/input.ods", fixture(display, false)]]);
    const result = await runSofficeCli(["--convert-to", "html", "/input.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(files.get("/input.html")).includes("data:image/png;base64,"), visible);
  }
});
