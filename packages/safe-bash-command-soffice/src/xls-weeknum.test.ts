import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readCfb, readBiffRecords } from "@poe-code/spreadsheet-format-xls/biff-binary";
import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, readZipArchiveEntries, createStoredZipArchive } from "./index.js";

// Apache POI (Apache-2.0), test-data/spreadsheet/WeekNumFunctionTestCaseData2013.xls,
// revision 52401ba0d834014c098a60873f24022ee401df3f.
const original = readFileSync(new URL("./fixtures/WeekNumFunctionTestCaseData2013.xls", import.meta.url));
assert.equal(createHash("sha256").update(original).digest("hex"), "e31ef3a53462d9e365cbc79478bc05762c47055e5f626ecd8fe97cd4dd5b44c2");
const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

for (const variant of ["original", "edited", "dirty", "uncached"]) for (const format of ["xlsx", "pdf"]) {
  test(`refreshes XLS WEEKNUM results (${variant}, ${format})`, async () => {
    const streams = new Map(readCfb(original, context));
    const workbook = streams.get("Workbook")!.slice();
    const view = new DataView(workbook.buffer, workbook.byteOffset, workbook.byteLength);
    assert.equal(view.getUint16(19034, true), 0x027e);
    assert.equal(view.getUint16(19038, true), 3);
    assert.equal(view.getUint16(19040, true), 4);
    if (variant !== "original") view.setUint32(19044, 39523 * 4 + 2, true);
    if (variant === "dirty") {
      let count = 0;
      for (const record of readBiffRecords(workbook, context)) {
        if (record.offset < 18135 || record.opcode !== 6) continue;
        const offset = record.offset + 4;
        if ([3, 4].includes(view.getUint16(offset, true)) && view.getUint16(offset + 2, true) === 1) {
          view.setUint16(offset + 14, 3, true); count++;
        }
      }
      assert.equal(count, 2);
    }
    streams.set("Workbook", workbook);
    let input = writeCfb(streams, context);
    let filename = "/input.xls";
    if (variant === "uncached") {
      const files = new Map([[filename, input]]);
      assert.equal((await runSofficeCli(["--convert-to", "xlsx", filename], files)).exitCode, 0);
      const entries = readZipArchiveEntries(files.get("/input.xlsx")!);
      const path = "xl/worksheets/sheet2.xml";
      let xml = new TextDecoder().decode(entries.get(path));
      for (const address of ["B4", "B5"]) {
        const start = xml.indexOf(`<c r="${address}"`), end = xml.indexOf("</c>", start) + 4;
        assert.ok(start >= 0 && end > start);
        const cell = xml.slice(start, end);
        const valueStart = cell.indexOf("<v>"), valueEnd = cell.indexOf("</v>") + 4;
        assert.ok(valueStart >= 0 && valueEnd > valueStart);
        xml = xml.slice(0, start) + cell.slice(0, valueStart) + cell.slice(valueEnd) + xml.slice(end);
      }
      entries.set(path, new TextEncoder().encode(xml));
      input = createStoredZipArchive(Object.fromEntries(entries));
      filename = "/input.xlsx";
    }
    let reference: Uint8Array | undefined;
    for (const route of ["buffered", "command"]) {
      const files = new Map([[filename, input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, filename, input);
      const args = ["--convert-to", format, "--outdir", "/out", filename];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: context.signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      const output = route === "buffered" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
      if (reference) assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
        format === "xlsx" ? readZipArchiveEntries(reference) : reference);
      reference = output;
      const expected = variant === "original" ? [11, 10] : [12, 11];
      if (format === "xlsx") {
        const sheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet2.xml")));
        const cells = sheet.children.find(n => n.localName === "sheetData")!.children.flatMap(n => n.children);
        for (const [address, value] of [["B4", expected[0]], ["B5", expected[1]], ["C4", 11], ["C5", 10], ["E4", variant === "original" ? 39516 : 39523]] as const) {
          const cell = cells.find(n => n.attributes.some(a => a.localName === "r" && a.value === address))!;
          assert.equal(cell.children.find(n => n.localName === "v")!.text, String(value), address);
        }
      } else {
        const pdf = PdfDocument.load(output), pages = pdf.extractPages();
        for (const [heading, values] of [["Formula", expected.map(String)], ["Expected Result", ["11", "10"]]] as const) {
          const pageIndex = pages.findIndex(page => page.blocks.some(block => block.lines.some(line => line.text === heading)));
          assert.ok(pageIndex >= 0);
          const lines = pages[pageIndex]!.blocks.flatMap(block => block.lines);
          const header = lines.find(line => line.text === heading)!;
          const right = Math.min(...lines.filter(line => line.bbox[0] > header.bbox[0] && line.bbox[1] === header.bbox[1]).map(line => line.bbox[0]));
          const glyphs = pdf.getPage(pageIndex).evaluateDisplayList().glyphs.filter(glyph =>
            glyph.bbox[0] >= header.bbox[0] && glyph.bbox[0] < right && glyph.bbox[3] < header.bbox[1]);
          const rows = [...new Set(glyphs.map(glyph => glyph.baselineY))].sort((a, b) => b - a).slice(0, 2);
          assert.deepEqual(rows.map(y => glyphs.filter(glyph => glyph.baselineY === y).map(glyph => glyph.unicode).join("")), values, heading);
        }
      }
    }
  });
}
