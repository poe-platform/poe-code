import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { parseSimpleSeparatedRows } from "@poe-code/spreadsheet-format-csv/sync-table";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

for (const route of ["bytes", "file"]) it(`preserves Calc numeric and string caches while calculating missing compatible results (${route})`, async () => {
  const source = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Data">
    <table:table-row><table:table-cell table:formula="of:=DAY(2)" office:value-type="float" office:value="1"/></table:table-row>
    <table:table-row><table:table-cell table:formula="of:=ORG.OPENOFFICE.DAYSINMONTH(1)" office:value-type="string" office:string-value="cached text"><text:p>cached text</text:p></table:table-cell></table:table-row>
    <table:table-row><table:table-cell table:formula="of:=[.A1]+41"/></table:table-row>
    <table:table-row><table:table-cell table:formula="of:=NOW()" office:value-type="float" office:value="12345"/></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const files = new Map([["/cache.ods", source]]);
  const filesystem = new MemoryFileSystem();
  await filesystem.writeFile("/cache.ods", source);
  const args = ["--convert-to", "pdf", "/cache.ods"];
  const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
    filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(result.exitCode, 0);
  const lines = PdfDocument.load(route === "bytes" ? files.get("/cache.pdf")! : await filesystem.readFile("/cache.pdf")).extractPages().flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text)));
  for (const expected of ["1", "cached text", "42", "12345"]) assert.ok(lines.includes(expected), JSON.stringify(lines));
});

it("preserves LibreOffice's date function fixture results in PDF and all 31 CSV rows", async () => {
  // LibreOffice core sc/qa/unit/data/ods/date-time-functions.ods at
  // 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
  const source = await readFile(new URL("./fixtures/date-time-functions.ods", import.meta.url));
  const files = new Map([["/dates.ods", source as Uint8Array]]);
  for (const target of ["csv", "pdf"]) {
    const result = await runSofficeCli(["--convert-to", target, "/dates.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const csv = new TextDecoder().decode(files.get("/dates.csv"));
  const expected = await readFile(new URL("./fixtures/date-time-functions.csv", import.meta.url), "utf8");
  assert.deepEqual(parseSimpleSeparatedRows(csv, ","), parseSimpleSeparatedRows(expected, ","));
  assert.equal(csv.trimEnd().split("\n").length, 31);
  const pdf = PdfDocument.load(files.get("/dates.pdf")!);
  assert.equal(pdf.pageCount, 2);
  assert.ok(!pdf.extractText().includes("#NAME?"));
  assert.ok(!pdf.extractText().includes("#N/A"));
  // Compare each reported row's painted glyphs, including repeated values that
  // text extraction may combine across adjacent rows or columns.
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const rows = [4, 7, 8, 9, 13, 16, 24, 26, 27, 29, 31];
  const values = ["3031121", "302829", "366365", "41749", "10", "23", "152", "1011", "5252", "189919001991", "12"];
  const first = glyphs.find(glyph => glyph.unicode === "3" && glyph.baselineY < 760)!;
  for (const [index, row] of rows.entries()) {
    const baseline = first.baselineY - (row - 1) * 12.81;
    const text = glyphs.filter(glyph => Math.abs(glyph.baselineY - baseline) < 0.1)
      .sort((a, b) => a.bbox[0] - b.bbox[0]).map(glyph => glyph.unicode).join("");
    assert.equal(text, values[index], `row ${row}`);
  }
});
