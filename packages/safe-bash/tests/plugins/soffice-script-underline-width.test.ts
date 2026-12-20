import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, evalSyncSoffice} from "../../src/commands/soffice/index.js";

test("bundled soffice truncates isolated script underline spans once", async () => {
  const properties = '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:kern w:val="0"/>';
  const body = [["Before ", "none", ""], ["111", "single", '<w:vertAlign w:val="superscript"/>'], ["after", "none", ""]]
    .map(([text, underline, script]) => `<w:r><w:rPr>${properties}<w:u w:val="${underline}"/>${script}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  const input = createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr>${properties}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)
  });
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = evalSyncSoffice(["--headless", "--convert-to", "pdf", "/input.docx"],
    path => files.get(path), (path, bytes) => {files.set(path, bytes); return true;});
  assert.notEqual(result, undefined);
  const page = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "Before 111after");
  assert.equal(page.paths.length, 1);
  const [start, end] = page.paths[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(start.x - page.glyphs[7]!.matrix[4]) < 1e-6);
  assert.ok(Math.abs(end.x - start.x - 11.5) < 1e-6);
  assert.deepEqual(files.get("/input.docx"), original);
});
