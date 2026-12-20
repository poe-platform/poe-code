import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../src/commands/soffice/index.js";

test("bundled synchronous soffice paints one background across kerned text and spaces", () => {
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:kern w:val="20"/><w:highlight w:val="yellow"/></w:rPr><w:t>HH HH</w:t></w:r></w:p></w:body></w:document>')
  });
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  assert.notEqual(evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.docx"],
    path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;}), undefined);
  assert.deepEqual(files.get("/input.docx"), original);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "HH HH");
  assert.equal(page.paths.length, 1);
  assert.equal(page.paths[0]!.segments.length, 1);
  assert.equal(page.paths[0]!.segments[0]!.kind, "rect");
  assert.deepEqual(page.paths[0]!.fillColor, {r: 1, g: 1, b: 0});
});
