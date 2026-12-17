import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {runSofficeCli} from "../../src/commands/soffice/index.js";

test("bundled soffice protects a full-sheet PDF with a configured watermark", async () => {
  const source = new TextEncoder().encode("Row\n" + Array.from({length: 70}, (_, index) => index + 1).join("\n") + "\n");
  const files = new Map([["/input.csv", source]]);
  const filter = {SinglePageSheets: {type: "boolean", value: true}, Watermark: "DRAFT", WatermarkColor: 0xff0000,
    WatermarkFontHeight: 10, WatermarkRotateAngle: 900, EncryptFile: true, DocumentOpenPassword: "test-password"};
  const result = await runSofficeCli(["--convert-to", `pdf:calc_pdf_Export:${JSON.stringify(filter)}`, "/input.csv"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const bytes = files.get("/input.pdf")!;
  assert.throws(() => PdfDocument.load(bytes));
  const pdf = PdfDocument.load(bytes, {password: "test-password"});
  assert.equal(pdf.pageCount, 1);
  assert.ok(pdf.extractText().includes("70"));
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.color.r === 1).map(glyph => glyph.unicode).join(""), "DRAFT");
  const rejected = await runSofficeCli(["--convert-to", 'pdf:calc_pdf_Export:{"UnknownPdfProperty":true}', "/input.csv"], files);
  assert.equal(rejected.exitCode, 1);
  assert.ok(rejected.stderr.includes("Unsupported PDF filter property"));
  assert.deepEqual(files.get("/input.pdf"), bytes);
  assert.deepEqual(files.get("/input.csv"), source);
});
