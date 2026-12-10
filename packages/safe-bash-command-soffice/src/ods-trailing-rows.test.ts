import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573:
// sc/qa/unit/data/ods/basic-cell-content.ods (MPL-2.0).
// SHA256: 634fe14c4daaf4e3e15db2dd3b72ba0deabb52d95a05d0f95764006c838ba0dc.
const fixture = new URL("./fixtures/basic-cell-content.ods", import.meta.url);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const attr = (node: ReturnType<typeof parseXml>, name: string) => node.attributes.find(a => a.name === name)?.value;
const expected = [
  ["Type", "Content"], ["Normal text", "LibreOffice Calc"], ["Normal numeric value", 12345],
  ["Text with encoded character", "A < B"], ["Numeric value of 0", 0], [], ["(add more later...)"]
];

for (const retained of [false, true]) it(`exports the original million-row ODS compactly (retained=${retained})`, async () => {
  const input = await readFile(fixture), files = new Map<string, Uint8Array>([["/input.ods", input]]);
  const filesystem = createMemoryFuseFileSystem(); await writeFuseFile(filesystem, "/input.ods", input);
  const args = ["--headless", "--convert-to", "xlsx", "/input.ods"];
  const result = retained ? await runSofficeFileCli(args, { filesystem:filesystem,
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(decode(bytes)); } }
  }) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0);
  const output = retained ? await readFuseFile(filesystem, "/input.xlsx") : files.get("/input.xlsx")!;
  const xmlBytes = readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml")!;
  assert.ok(xmlBytes.length < 10000);
  const xml = parseXml(decode(xmlBytes));
  assert.equal(attr(xml.children.find(n => n.localName === "dimension")!, "ref"), "A1:B7");
  assert.ok(Math.abs(Number(attr(xml.children.find(n => n.localName === "sheetFormatPr")!, "defaultRowHeight")) - 12.1) < 0.01);
  const rows = xml.children.find(n => n.localName === "sheetData")!.children;
  assert.ok(rows.length <= 7);
  const cells = rows.flatMap(row => row.children);
  assert.ok(cells.length <= 14, "only the used A1:B7 range is materialized");
  assert.equal(cells.filter(cell => cell.children.some(node => ["v", "is", "f"].includes(node.localName))).length, 11);
  assert.deepEqual(cells.filter(cell => !cell.children.length).map(cell => attr(cell, "r")), ["A6", "B6", "B7"]);
  assert.ok(cells.filter(cell => !cell.children.length).every(cell => attr(cell, "s")), "blank cells retain their style");
  const book = XLSX.read(output, { type: "array" });
  assert.deepEqual(book.SheetNames, ["Sheet1"]);
  assert.deepEqual(XLSX.utils.sheet_to_json(book.Sheets.Sheet1!, { header: 1 }), expected);
  if (retained) assert.deepEqual((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.ods", "input.xlsx"]);
});

for (const retained of [false, true]) it(`honors timed XLSX cancellation and preserves the destination (retained=${retained})`, async () => {
  const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"><office:automatic-styles>
    <style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="24pt"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data">
    <table:table-row table:style-name="row" table:visibility="collapse" table:number-rows-repeated="10000"><table:table-cell/></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const saved = new TextEncoder().encode("existing workbook");
  const files = new Map([["/input.ods", input], ["/input.xlsx", saved]]);
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.ods", input); await writeFuseFile(filesystem, "/input.xlsx", saved);
  const controller = new AbortController(), reason = new Error("timed cancellation");
  const timer = setTimeout(() => controller.abort(reason), 10);
  try {
    const args = ["--convert-to", "xlsx", "/input.ods"];
    await assert.rejects(retained ? runSofficeFileCli(args, { filesystem:filesystem, signal: controller.signal,
      stdout: { async write() {} }, stderr: { async write() {} }
    }) : runSofficeCli(args, files, "/", { signal: controller.signal }), error => error === reason);
    assert.deepEqual(retained ? await readFuseFile(filesystem, "/input.xlsx") : files.get("/input.xlsx"), saved);
    if (retained) assert.deepEqual((await readFuseDirectory(filesystem, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.ods", "input.xlsx"]);
  } finally { clearTimeout(timer); }
});

for (const format of ["csv", "pdf"]) it(`keeps original ODS ${format} content`, async () => {
  const files = new Map<string, Uint8Array>([["/input.ods", await readFile(fixture)]]);
  const result = await runSofficeCli(["--convert-to", format, "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const bytes = files.get(`/input.${format}`)!;
  if (format === "csv") assert.equal(decode(bytes), 'Type,Content\n"Normal text","LibreOffice Calc"\n"Normal numeric value",12345\n"Text with encoded character","A < B"\n"Numeric value of 0",0\n,\n"(add more later...)",\n');
  else {
    const pdf = PdfDocument.load(bytes);
    const text = pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
    for (const cell of expected.flat()) assert.ok(text.includes(String(cell)), `Missing PDF text: ${cell}`);
  }
});
