import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCli} from "../../src/commands/soffice/index.js";

test("bundled soffice keeps a smaller continuous section on the current PDF page", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    '<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr><w:r><w:t>FIRST</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>LAST</w:t></w:r></w:p><w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="7200" w:h="10080"/></w:sectPr>' +
    '</w:body></w:document>')});
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  assert.deepEqual([page.width, page.height, page.extractText().trim()], [612, 792, "FIRST\nLAST"]);
  assert.deepEqual(files.get("/input.docx"), original);
});
