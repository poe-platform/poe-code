import { xlsxMetadata } from "./xlsx-parts.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const sheet = (text: string) => encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row></sheetData></worksheet>`);
const input = createStoredZipArchive({
  ...Object.fromEntries(Object.entries(xlsxMetadata("Jan")).map(([path, xml]) => [path, encode(xml)])),
  "xl/worksheets/sheet1.xml": sheet("remember the milk"),
  "xl/worksheets/january.xml": sheet("jan"),
  "xl/worksheets/february.xml": sheet("feb"),
  "xl/workbook.xml": encode('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Jan" r:id="a"/><sheet name="Feb &amp; more" r:id="b"/><sheet name="Notes" r:id="c"/></sheets></workbook>'),
  "xl/_rels/workbook.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Id="c" Target="worksheets/sheet1.xml"/><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Id="b" Target="/xl/worksheets/february.xml"/><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Id="a" Target="worksheets/january.xml"/></Relationships>')
});
for (const mode of ["sync", "async", "file"] as const) for (const format of mode === "sync" ? ["html"] : ["html", "pdf"])
it(`exports every worksheet in workbook order (${mode}, ${format})`, async () => {
  const files = new Map([["/book.xlsx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/book.xlsx", input);
  const args = ["--convert-to", format, "/book.xlsx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, { filesystem:fs, stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 0);
  const bytes = mode === "file" ? await readFuseFile(fs, `/book.${format}`) : files.get(`/book.${format}`)!;
  if (format === "html") {
    const html = new TextDecoder().decode(bytes);
    assert.equal(html.split('<table cellspacing="0">').length - 1, 3);
    assert.ok(html.includes("Overview"));
    assert.ok(html.includes('href="#sheet-2"'));
    assert.ok(html.includes("Sheet 2: <em>Feb &amp; more</em>"));
    assert.ok(html.indexOf("<td>jan</td>") < html.indexOf("<td>feb</td>"));
    assert.ok(html.includes("<td>remember the milk</td>"));
  } else {
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 3);
    for (const [index, text] of ["jan", "feb", "remember the milk"].entries())
      assert.equal(pdf.getPage(index).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), text);
  }
});

for (const mode of ["sync", "async", "file"] as const) it(`rejects a missing worksheet without replacing output (${mode})`, async () => {
  const broken = createStoredZipArchive({
    "xl/workbook.xml": encode('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Missing" r:id="a"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Id="a" Target="worksheets/absent.xml"/></Relationships>')
  });
  const files = new Map([["/book.xlsx", broken], ["/book.pdf", encode("existing")]]), fs = createMemoryFuseFileSystem();
  for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
  const args = ["--convert-to", "pdf", "/book.xlsx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, { filesystem:fs, stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 1);
  assert.equal(new TextDecoder().decode(mode === "file" ? await readFuseFile(fs, "/book.pdf") : files.get("/book.pdf")), "existing");
});
