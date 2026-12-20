import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../../src/commands/soffice/index.js";

test("bundled soffice aligns an isolated script underline with its device span", () => {
  const body = [["Before ", "none", ""], ["1", "single", '<w:vertAlign w:val="superscript"/>'], ["after.", "none", ""]]
    .map(([text, underline, script]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:kern w:val="0"/><w:u w:val="${underline}"/>${script}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  const input = createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>'),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)
  });
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  assert.notEqual(evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.docx"], path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;}), undefined);
  const page = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "Before 1after.");
  assert.equal(page.paths.length, 1);
  const path = page.paths[0]!, [start, end] = path.segments, glyph = page.glyphs[7]!;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(start.x - glyph.matrix[4]) < 1e-6, `underline ${start.x}, text ${glyph.matrix[4]}`);
  // Recorded WASM width: the 720dpi device truncates the layout span.
  assert.ok(Math.abs(end.x - start.x - 3.8) < 0.0001);
  assert.equal(path.strokeWidth, 0.4);
  assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, start.x, glyph.baselineY]);
  assert.deepEqual(files.get("/input.docx"), original);
});
