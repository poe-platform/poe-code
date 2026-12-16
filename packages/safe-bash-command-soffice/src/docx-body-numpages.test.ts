import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (complex: boolean) => complex
  ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> NUM</w:instrText></w:r><w:r><w:instrText>PAGES \\* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run("99") + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
  : '<w:fldSimple w:instr=" NUMPAGES ">' + run("99") + '</w:fldSimple>';
const document = (body: string) => createStoredZipArchive({"word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>'), "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="3600"/><w:pgMar w:top="720" w:bottom="720" w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`)});
async function convert(input: Uint8Array, mode: "command" | "sync", filter = "pdf") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  await writeFuseFile(fs, "/doc.docx", input);
  const args = ["--headless", "--convert-to", filter, "/doc.docx"];
  let diagnostic = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
  assert.deepEqual(mode === "sync" ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
  return PdfDocument.load(mode === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
}
for (const mode of ["command", "sync"] as const) {
  it(`evaluates the supplied stale NUMPAGES field (${mode})`, async () => {
    const pdf = await convert(new Uint8Array(await readFile(new URL("./fixtures/body-numpages.docx", import.meta.url))), mode);
    assert.equal(pdf.pageCount, 2);
    assert.ok(pdf.getPage(0).extractText().includes("Field: 2"));
  });
  for (const complex of [false, true]) {
    it(`uses physical totals in tables despite a numbering restart (${mode}, ${complex})`, async () => {
      const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p>' + run("Total: ") + field(complex) + run(" literal 99") + '</w:p></w:tc></w:tr></w:tbl><w:p><w:pPr><w:pageBreakBefore/></w:pPr>' + run("Second") + '</w:p><w:sectPr><w:pgNumType w:start="99"/></w:sectPr></w:body></w:document>')});
      const pdf = await convert(input, mode);
      assert.equal(pdf.pageCount, 2);
      assert.equal(pdf.getPage(0).extractText().trim(), "Total: 2 literal 99");
    });
    const input = () => document(`<w:p>${Array.from({length: 32}, (_, index) => (index ? '<w:r><w:br/></w:r>' : "") + run("Total: ") + field(complex) + run(" literal 99")).join("")}</w:p>`);
    it(`resolves NUMPAGES after automatic page growth (${mode}, ${complex})`, async () => {
      const pdf = await convert(input(), mode);
      assert.ok(pdf.pageCount >= 3);
      for (let page = 0; page < pdf.pageCount; page++) {
        const lines = pdf.getPage(page).extractText().trim().split("\n");
        for (const line of lines) assert.equal(line.trim(), `Total: ${pdf.pageCount} literal 99`);
      }
    });
    it(`keeps the full NUMPAGES value in a page range (${mode}, ${complex})`, async () => {
      const full = await convert(input(), mode);
      const pdf = await convert(input(), mode, 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"2"}}');
      assert.equal(pdf.pageCount, 1);
      assert.equal(pdf.getPage(0).extractText(), full.getPage(1).extractText());
      assert.ok(pdf.getPage(0).extractText().includes(`Total: ${full.pageCount} literal 99`));
    });
  }
}
