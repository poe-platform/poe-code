import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readBiff } from "@poe-code/spreadsheet-format-xls/biff";
import { readXlsx } from "@poe-code/spreadsheet-format-xlsx/xlsx";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, readZipArchiveEntries } from "./index.js";

// Apache POI (Apache-2.0), test-data/spreadsheet/duprich1.xls at
// 52401ba0d834014c098a60873f24022ee401df3f. Native LibreOffice: nine pages,
// 50.23pt default columns, and page three starts at 03/05.
const input = new Uint8Array(readFileSync(new URL("./fixtures/duprich1.xls", import.meta.url)));
for (const route of ["buffered", "command"]) test(`BIFF default widths retain native pagination (${route})`, async () => {
  const context = { signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
  const original = await readBiff(input, context);
  const values = (book: typeof original) => book.sheets.map(sheet => sheet.cells.map(({ row, column, value }) => ({ row, column, value })));
  assert.equal(original.sheets.flatMap(sheet => sheet.cells).filter(cell => cell.value.kind === "string").length, 505);
  const files = new Map<string, Uint8Array>([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xls", input);
  const conversions = [["xls", "pdf"], ["xls", "xlsx"]];
  if (route === "buffered") conversions.push(["xlsx", "pdf"]);
  for (const [source, format] of conversions) {
    const args = ["--convert-to", format!, `/input.${source}`];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "buffered" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
    if (format === "pdf") {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 9);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const name = glyphs.findIndex(g => g.unicode === "N");
      const lau = glyphs.findIndex((g, i) => i > name && g.unicode === "L");
      assert.ok(Math.abs(glyphs[lau]!.matrix[4] - glyphs[name]!.matrix[4] - 50.23) < 0.1);
      for (const [page, date] of [[2, "03/05"], [3, "13/05"], [4, "23/05"], [6, "07/05"], [7, "17/05"], [8, "27/05"]] as const) {
        const text = pdf.getPage(page).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
        assert.ok(text.startsWith(date), text);
      }
    } else {
      assert.deepEqual(values(await readXlsx(output, context)), values(original));
      const entries = readZipArchiveEntries(output);
      for (let sheet = 1; sheet <= 3; sheet++) {
        const xml = parseXml(new TextDecoder().decode(entries.get(`xl/worksheets/sheet${sheet}.xml`)));
        const format = xml.children.find(n => n.localName === "sheetFormatPr")!;
        const width = Number(format.attributes.find(a => a.localName === "defaultColWidth")!.value);
        assert.ok(Math.abs(width - 9.0546875) < 0.01, String(width));
      }
    }
  }
  assert.deepEqual(route === "buffered" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
});

// A second Normal font exercises font measurement independently of the Arial fixture.
test("measures Times New Roman 12pt BIFF defaults and honors STANDARDWIDTH precedence", async () => {
  const { BiffOutput, words } = await import("@poe-code/spreadsheet-format-xls/biff-write-binary");
  const { calcXlsFormat } = await import("./xls-widths.js");
  const context = { signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
  for (const standard of [false, true]) {
    const output = new BiffOutput(context, 8224);
    output.record(0x809, words(0x600, 16, 0, 0));
    const font = new Uint8Array(31), view = new DataView(font.buffer);
    view.setUint16(0, 240, true); view.setUint16(6, 400, true);
    font[14] = 15; font.set(new TextEncoder().encode("Times New Roman"), 16);
    output.record(0x31, font); output.record(0xe0, new Uint8Array(20));
    if (standard) output.record(0x99, words(2560));
    output.record(0x55, words(8));
    output.record(0x7d, words(0, 0, 15 * 256, 0, 0, 0)); output.record(10);
    const bytes = output.finish();
    const pdf = await calcXlsFormat("pdf").services[0]!.read!(bytes, context);
    assert.equal(pdf.sheets[0]!.view?.defaultColumnWidth, standard ? 59.95 : 53.4);
    assert.equal(pdf.sheets[0]!.columns![0]!.sizePoints, 89.95);
    const xlsx = await calcXlsFormat("xlsx").services[0]!.read!(bytes, context);
    assert.equal(xlsx.sheets[0]!.view?.defaultColumnWidth, standard ? 59.953125 : 53.4140625);
    assert.equal(xlsx.sheets[0]!.columns![0]!.sizePoints, 90);
  }
});
