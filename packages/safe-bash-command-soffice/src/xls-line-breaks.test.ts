import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readCfb } from "@poe-code/spreadsheet-format-xls/biff-binary";
import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, readZipArchiveEntries } from "./index.js";

// LibreOffice core (MPL-2.0), sc/qa/unit/data/xls/cell-multi-line.xls at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
const original = readFileSync(new URL("./fixtures/cell-multi-line.xls", import.meta.url));
for (const fontSize of [11, 16]) for (const bothUnwrapped of [false, true]) it(`honors BIFF wrap-off before PDF row measurement (both=${bothUnwrapped}, font=${fontSize})`, async t => {
  t.mock.method(Date, "now", () => Date.UTC(2000, 0, 1));
  assert.equal(createHash("sha256").update(original).digest("hex"), "1edfbb525b7f63e9b5342337a2f4595b943eee2d2d3c7ffa1766e307b893a74c");
  let input: Uint8Array = new Uint8Array(original);
  if (bothUnwrapped || fontSize !== 11) {
    const context = { signal: new AbortController().signal, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
    const streams = readCfb(original, context);
    const workbook = streams.get("Workbook")!;
    const view = new DataView(workbook.buffer, workbook.byteOffset, workbook.byteLength);
    assert.equal(view.getUint16(23833, true), 0xfd);
    assert.equal(view.getUint16(23841, true), 63);
    if (bothUnwrapped) view.setUint16(23841, 62, true);
    assert.equal(view.getUint16(268, true), 0x31);
    assert.equal(view.getUint16(272, true), 220);
    view.setUint16(272, fontSize * 20, true);
    input = writeCfb(streams, context);
  }
  const files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xls", input);
  for (const [source, format] of [["xls", "pdf"], ["xls", "csv"], ["xls", "xlsx"], ["xlsx", "pdf"], ["xlsx", "csv"]]) {
    const args = ["--convert-to", format!, `/input.${source}`];
    const buffered = await runSofficeCli(args, files);
    assert.equal(buffered.exitCode, 0, buffered.stderr);
    assert.equal(buffered.stderr, "");
    let stderr = "";
    const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(command.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = files.get(`/input.${format}`)!;
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), output);
    if (format === "csv") assert.equal(new TextDecoder().decode(output), '"Line1\nLine2\nLine3"\n"Line1\nLine2\nLine3"\n');
    if (format === "xlsx") {
      const styles = parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get("xl/styles.xml")));
      const font = styles.children.find(node => node.localName === "fonts")!.children[0]!;
      assert.equal(font.children.find(node => node.localName === "sz")!.attributes[0]!.value, String(fontSize));
    }
    if (format === "pdf") {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      for (const glyph of glyphs) assert.equal(glyph.fontSize, fontSize, `${source} PDF font size`);
      const lines = glyphs.filter(glyph => glyph.unicode === "L");
      assert.equal(lines.length, 6);
      assert.equal(new Set(lines.slice(0, 3).map(glyph => glyph.baselineY)).size, 1);
      assert.equal(new Set(lines.slice(3).map(glyph => glyph.baselineY)).size, bothUnwrapped ? 1 : 3);
      const clip = lines[0]!.clipRect!;
      assert.equal(clip[3] - clip[1], source === "xlsx" && fontSize === 16 ? 19 : 15,
        "XLSX automatic rows fit enlarged text; direct XLS retains its saved height");
      // XLSX may auto-fit the taller control after export; direct XLS retains source rows.
      if (source === "xls" || fontSize === 11)
        assert.ok(Math.abs(lines[0]!.baselineY - lines[5]!.baselineY - 45) < 0.01, "bottom-aligned second row stays in place");
    }
  }
  assert.deepEqual(await readFuseFile(fs, "/input.xls"), input);
});

it("preserves UTF-8 rich-text offsets when suppressing BIFF hard breaks", async () => {
  const { readBiff } = await import("@poe-code/spreadsheet-format-xls/biff");
  const { calcPdf } = await import("./calc-pdf.js");
  const { calcFonts } = await import("./calc-fonts.js");
  const context = { signal: new AbortController().signal, limits: defaultSsconvertLimits, fonts: calcFonts,
    environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
  const originalBook = await readBiff(original, context);
  const book = { ...originalBook, sheets: originalBook.sheets.slice(0, 1).map(sheet => ({ ...sheet,
    cells: [{ ...sheet.cells[0]!, value: { kind: "string" as const, value: "é\r\nBIG\nend" },
      richText: [{ start: 4, end: 7, attributes: { family: "Times New Roman" } }] }]
  })) };
  const before = structuredClone(book.sheets[0]!.cells);
  const pdf = PdfDocument.load(await calcPdf.write!(book, [], context));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "éBIGend");
  assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, 1);
  assert.ok(glyphs.slice(1, 4).every(glyph => glyph.fontName?.includes("LiberationSerif")));
  assert.ok([glyphs[0]!, ...glyphs.slice(4)].every(glyph => !glyph.fontName?.includes("LiberationSerif")));
  assert.deepEqual(book.sheets[0]!.cells, before, "PDF normalization must not mutate the workbook");
});

it("measures optimal BIFF rows in the same point units as XLSX", async () => {
  const { readBiff } = await import("@poe-code/spreadsheet-format-xls/biff");
  const { calcRowHeights } = await import("./calc-row-heights.js");
  const context = { signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
  const book = await readBiff(original, context);
  const sheet = { ...book.sheets[0]!, rows: [{ index: 1, sizePoints: 1, style: { odf: {
    children: [{ name: "table-row-properties", attributes: [{ name: "use-optimal-row-height",
      namespace: "urn:oasis:names:tc:opendocument:xmlns:style:1.0", value: "true" }] }]
  } } }] };
  const biff = await calcRowHeights(sheet, context);
  const xlsx = await calcRowHeights({ ...sheet, view: { ...sheet.view, biff: false, xlsx: true } }, context);
  assert.ok(biff.rows!.find(row => row.index === 1)!.sizePoints! > 30);
  assert.deepEqual(biff.rows!.find(row => row.index === 1), xlsx.rows!.find(row => row.index === 1));
});
