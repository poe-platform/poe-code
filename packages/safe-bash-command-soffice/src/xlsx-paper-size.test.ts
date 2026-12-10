import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

for (const [paper, pages, width, height] of [
  [8, 1, 1190.551, 841.890],
  [9, 2, 841.890, 595.276],
  [1, 2, 792, 612]
] as const) it(`preserves XLSX paper size ${paper} and pagination through both PDF APIs`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "[Content_Types].xml": encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'),
    "_rels/.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    "xl/workbook.xml": encode('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    "xl/worksheets/sheet1.xml": encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="6" width="30" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Product</t></is></c><c r="F1"><v>12345</v></c></row></sheetData><pageSetup paperSize="${paper}" orientation="landscape" scale="100"/></worksheet>`)
  });
  let reference: Uint8Array | undefined;
  for (const route of ["buffered", "command"]) {
    const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const bytes = route === "buffered" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (reference) assert.deepEqual(bytes, reference);
    reference = bytes;
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, pages);
    for (let index = 0; index < pdf.pageCount; index++) {
      const size = pdf.getPage(index).getSize();
      assert.ok(Math.abs(size.width - width) < 0.01);
      assert.ok(Math.abs(size.height - height) < 0.01);
    }
    const texts = Array.from({ length: pdf.pageCount }, (_, index) => pdf.getPage(index).extractText());
    assert.ok(texts[0]!.includes("Product"));
    assert.ok(texts[pages - 1]!.includes("12345"));
    assert.deepEqual(route === "buffered" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), input);
  }
});
