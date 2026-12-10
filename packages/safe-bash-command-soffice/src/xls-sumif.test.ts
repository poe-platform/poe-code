import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readCfb } from "@poe-code/spreadsheet-format-xls/biff-binary";
import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, readZipArchiveEntries, createStoredZipArchive } from "./index.js";

import { convertSpreadsheet } from "./spreadsheet.js";
import { xlsxMetadata } from "./xlsx-parts.js";

// Apache POI (Apache-2.0), test-data/spreadsheet/sumifformula.xls,
// revision 52401ba0d834014c098a60873f24022ee401df3f.
const original = readFileSync(new URL("./fixtures/sumifformula.xls", import.meta.url));
assert.equal(createHash("sha256").update(original).digest("hex"), "4854f17d97da6c3c59e5503d2fa6ef7ed11330f338334479d22286f6702e60e7");
const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

for (const variant of ["original", "range", "sum", "cache", "dirty", "uncached"]) for (const format of ["csv", "xlsx", "pdf"]) {
  test(`refreshes XLS SUMIF results (${variant}, ${format})`, async () => {
    const streams = new Map(readCfb(original, context));
    const workbook = streams.get("Workbook")!.slice();
    const view = new DataView(workbook.buffer, workbook.byteOffset, workbook.byteLength);
    assert.equal(view.getFloat64(1774, true), 5);
    const editedRange = ["range", "dirty", "uncached"].includes(variant);
    if (editedRange || variant === "sum") {
      const number = new DataView(new ArrayBuffer(8));
      number.setFloat64(0, editedRange ? 4500 : 7, true);
      view.setUint32(editedRange ? 1874 : 1902, number.getUint32(4, true), true);
    }
    if (variant === "cache") view.setFloat64(1774, 987654, true);
    if (variant === "dirty") view.setUint16(1782, 3, true);
    if (variant === "uncached") workbook.set([3, 0, 0, 0, 0, 0, 255, 255], 1774);
    streams.set("Workbook", workbook);
    const input = writeCfb(streams, context);
    const expected = editedRange ? 9 : variant === "sum" ? 7 : 5;
    let reference: Uint8Array | undefined;
    for (const route of ["async", "command"]) {
      const files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xls", input);
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.xls"];
      let stderr = "";
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: context.signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      const output = route === "async" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
      if (reference) assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
        format === "xlsx" ? readZipArchiveEntries(reference) : reference);
      reference = output;
      if (format === "csv") {
        assert.equal(new TextDecoder().decode(output), `1000,1,${expected}\n2000,2,\n3000,3,\n${editedRange ? 4500 : 4000},4,\n5000,${variant === "sum" ? 7 : 5},\n`);
      } else if (format === "xlsx") {
        const entries = readZipArchiveEntries(output);
        const sheet = parseXml(new TextDecoder().decode(entries.get("xl/worksheets/sheet1.xml")));
        const cell = sheet.children.find(n => n.localName === "sheetData")!.children.flatMap(n => n.children)
          .find(n => n.attributes.some(a => a.localName === "r" && a.value === "C1"))!;
        assert.equal(cell.children.find(n => n.localName === "v")!.text, String(expected));
        assert.equal(cell.children.find(n => n.localName === "f")!.text, 'SUMIF(A1:A5,">4000",B1:B5)');
        const book = parseXml(new TextDecoder().decode(entries.get("xl/workbook.xml")));
        assert.deepEqual(book.children.find(n => n.localName === "sheets")!.children.map(n => n.attributes.find(a => a.localName === "name")!.value), ["Sheet1", "Sheet2", "Sheet3"]);
      } else {
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.getPages().length, 1);
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        const top = Math.max(...glyphs.map(g => g.baselineY));
        assert.equal(glyphs.filter(g => Math.abs(g.baselineY - top) < 3).map(g => g.unicode).join(""), `10001${expected}`);
      }
    }
  });
}

for (const [formula, expected] of [
  ['SUMIF(A1:A2,">=2",B1:B2)', 20],
  ['SUMIF(A1:A2,"<=1",B1:B2)', 10],
  ['SUMIF(A1:A2,"<>1",B1:B2)', 20],
  ['SUMIF(A1:A2,"<2",B1:B2)', 10],
  ['SUMIF(A1:A2,"=2",B1:B2)', 20],
  ['SUMIF(A1:A2,2,B1:B2)', 20],
  ['SUMIF(A1:A2,"2")', 2],
  ['SUMIF(A1:A2,"2e0",B1:B2)', 20],
  ['SUMIF(A1:A2,"a.*",B1:B2)', 987654],
  ['SUMIF(A1:A2,">1/1/2000",B1:B2)', 987654],
  ['SUMIF(A1:A2,">1",B1)', 987654],
  ['SUMIF([other.xlsx]Sheet1!A1:A2,">1",B1:B2)', 987654],
  ['UNKNOWN(A1)', 987654]
] as const) {
  test(`classifies cached formula ${formula}`, async () => {
    const source = createStoredZipArchive(Object.fromEntries(Object.entries({
      ...xlsxMetadata("Sheet1"),
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
        <row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>10</v></c><c r="C1"><f>${formula.replaceAll("<", "&lt;")}</f><v>987654</v></c></row>
        <row r="2"><c r="A2"><v>2</v></c><c r="B2"><v>20</v></c></row>
      </sheetData></worksheet>`
    }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
    const output = await convertSpreadsheet(source, "input.xlsx", "csv", undefined, context.signal);
    assert.equal(new TextDecoder().decode(output), `1,10,${expected}\n2,20,\n`);
  });
}
