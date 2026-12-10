import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { parseSimpleSeparatedRows } from "@poe-code/spreadsheet-format-csv/sync-table";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core sc/qa/unit/data/ods/shared-formula/column-labels.ods at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
// SHA256 cad0f582e4244a8a1abde7dec62428960278de15fde4a736a1035c671f24ff36.
// The edited control changes only A2's office:value/text:p from 0 to 2.
// The uncached control additionally removes office:value/text:p from formula
// cells. Both preserve all namespace declarations and other ZIP entry contents.
for (const variant of ["original", "edited", "uncached"]) for (const route of ["bytes", "file"]) for (const target of ["csv", "pdf"]) {
  it(`exports current ODS column-label arithmetic to CSV and PDF (${variant}, ${route}, ${target})`, async () => {
    const source = await readFile(new URL(`./fixtures/column-labels${variant === "original" ? "" : "-" + variant}.ods`, import.meta.url));
    const files = new Map<string, Uint8Array>([["/labels.ods", source]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/labels.ods", source);
    const rows = [variant === "original" ? [0, 5, 5, 0, 0] : [2, 5, 7, 10, 0.4],
      [10, 5, 15, 50, 2], [24, 6, 30, 144, 4], [21, 7, 28, 147, 3], [40, 8, 48, 320, 5]];
    const args = ["--headless", "--convert-to", target, "/labels.ods"];
    let stderr = "";
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "bytes" ? files.get(`/labels.${target}`)! : await readFuseFile(filesystem, `/labels.${target}`);
    if (target === "csv") {
      assert.equal(new TextDecoder().decode(output), "a,b,add,multi,div\n" + rows.map(row => row.join(",") + "\n").join(""));
    } else {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))].sort((a, b) => b - a);
      const text = baselines.map(y => glyphs.filter(glyph => glyph.baselineY === y)
        .sort((a, b) => a.bbox[0] - b.bbox[0]).map(glyph => glyph.unicode).join(""));
      const header = text.indexOf("abaddmultidiv");
      assert.ok(header >= 0);
      assert.deepEqual(text.slice(header + 1, header + 6), rows.map(row => row.join("")));
    }
  });
}

for (const route of ["bytes", "file"]) it(`refreshes arithmetic chains without recalculating cached Calc dependents (${route})`, async () => {
  const source = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2">
    <office:body><office:spreadsheet><table:table table:name="Data"><table:table-row>
    <table:table-cell table:formula="of:=[.B1]+1" office:value-type="float" office:value="1"/>
    <table:table-cell table:formula="of:=[.C1]*2" office:value-type="float" office:value="0"/>
    <table:table-cell office:value-type="float" office:value="2"/>
    <table:table-cell table:formula="of:=DAY([.A1])" office:value-type="float" office:value="4"/>
    <table:table-cell table:formula="of:=ORG.OPENOFFICE.DAYSINMONTH([.A1])" office:value-type="string" office:string-value="cached text"><text:p>cached text</text:p></table:table-cell>
    <table:table-cell table:formula="of:=[.D1]+1" office:value-type="float" office:value="99"/>
    </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`) });
  const files = new Map<string, Uint8Array>([["/chain.ods", source]]), filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/chain.ods", source);
  for (const target of ["csv", "pdf", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1"]) {
    const args = ["--convert-to", target, "/chain.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    const path = target === "csv" ? "/chain.csv" : target === "pdf" ? "/chain.pdf" : "/chain-Data.csv";
    const output = route === "bytes" ? files.get(path)! : await readFuseFile(filesystem, path);
    if (target === "pdf") {
      const text = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("");
      // This ODS declares no header or footer; only cell content should print.
      assert.equal(text, "5424cached text5");
    } else assert.deepEqual(parseSimpleSeparatedRows(new TextDecoder().decode(output), ","), [["5", "4", "2", "4", "cached text", "5"]]);
  }
});
