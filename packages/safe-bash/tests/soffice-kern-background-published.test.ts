import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../src/commands/soffice/index.js";

for (const size of [12, 24])
test(`bundled synchronous soffice aligns the background across ${size}pt kerned text`, () => {
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="${size * 2}"/><w:kern w:val="20"/><w:highlight w:val="yellow"/></w:rPr><w:t>HH HH</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)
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
  const rect = page.paths[0]!.segments[0]!;
  assert.ok(rect.kind === "rect");
  assert.equal(rect.y, size === 24 ? 692.45 : 706.25);
  assert.ok(Math.abs(rect.height - (size === 24 ? 27.55 : 13.75)) < 1e-6);
  assert.equal(rect.y + rect.height, 720);
  assert.deepEqual(page.paths[0]!.fillColor, {r: 1, g: 1, b: 0});
});
