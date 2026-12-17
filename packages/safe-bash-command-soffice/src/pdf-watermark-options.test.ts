import {PdfWatermark} from "./pdf-watermark.js";
import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument, dictGet} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";

const source = createStoredZipArchive({"word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>')});
async function convert(options: object, sync: boolean) {
  const files = new Map([["/input.docx", source]]);
  const args = ["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(options)}`, "/input.docx"];
  const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), source);
  return PdfDocument.load(files.get("/input.pdf")!);
}
// PDFExport::ImplWriteWatermark in LibreOffice 24.8 uses RGB colors, points,
// named fonts, and counterclockwise angles measured in tenths of a degree.
for (const sync of [false, true]) {
  it(`honors watermark color, font, size and rotation (${sync ? "sync" : "retained"})`, async () => {
    const pdf = await convert({Watermark: "DRAFT", WatermarkColor: {type: "long", value: 0xff0000},
      WatermarkFontName: {type: "string", value: "Courier"}, WatermarkFontHeight: {type: "long", value: 24},
      WatermarkRotateAngle: {type: "long", value: 450}}, sync);
    const page = pdf.getPage(0), marks = page.evaluateDisplayList().glyphs.filter(g => g.color.r === 1);
    assert.equal(marks.map(g => g.unicode).join(""), "DRAFT");
    assert.ok(Math.abs(marks[0]!.fontSize - 24) < 0.001);
    assert.ok(Math.abs(marks[0]!.matrix[0] - Math.SQRT1_2) < 0.001);
    assert.ok(Math.abs(marks[0]!.matrix[1] - Math.SQRT1_2) < 0.001);
    assert.deepEqual(marks[0]!.color, {r: 1, g: 0, b: 0});
    const fonts = pdf.cos.resolveDict(dictGet(page.getResourcesDict(), "Font"))!;
    const font = pdf.cos.resolveDict(dictGet(fonts, "WatermarkFont"))!;
    const name = dictGet(font, "BaseFont");
    assert.ok(name?.kind === "name" && name.decoded.includes("Mono"));
    assert.ok(pdf.extractText().includes("Body"));
  });
  it(`tiles watermarks and gives a plain watermark precedence (${sync ? "sync" : "retained"})`, async () => {
    const pdf = await convert({TiledWatermark: {type: "string", value: "PRIVATE"}}, sync);
    const marks = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.color.r > 0);
    assert.ok(marks.length > 4 * "PRIVATE".length);
    assert.ok(marks.some(g => g.matrix[1] > 0));
    const plain = await convert({Watermark: "DRAFT", TiledWatermark: "PRIVATE"}, sync);
    assert.ok(!plain.extractText().includes("PRIVATE"));
    assert.equal(plain.getPage(0).evaluateDisplayList().glyphs.filter(g => g.color.g === 1).map(g => g.unicode).join(""), "DRAFT");
  });
}

it("bounds tiled expansion and preserves cancellation", () => {
  const controller = new AbortController();
  const watermark = PdfWatermark.fromFilter({TiledWatermark: "PRIVATE".repeat(100)}, controller.signal)!;
  assert.throws(() => watermark.content(2000, 200000).next(), /glyph limit/);
  controller.abort(new Error("stop watermark"));
  assert.throws(() => watermark.content(612, 792).next(), /stop watermark/);
});
