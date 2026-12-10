import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

function colors(bytes: Uint8Array): number[][] {
  const pdf = PdfDocument.load(bytes);
  return Array.from({ length: pdf.pageCount }, (_, index) => pdf.getPage(index).evaluateDisplayList().paths
    .filter(path => path.fillColor).map(path => [path.fillColor!.r, path.fillColor!.g, path.fillColor!.b].map(c => Math.round(c * 255)))).flat();
}

// LibreOffice core sc/qa/unit/data/xlsx/cond_format_theme_color3.xlsx,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0), plus isolated controls.
for (const fixture of ["cond_format_theme_color3", "color-scale-only", "color-scale-no-rules"]) it(`renders ${fixture} with theme/tint colors and file parity`, async () => {
  const input = await readFile(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url));
  const files = new Map([["/input.xlsx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.pdf")!;
  const fills = colors(output);
  const expected = [[175, 171, 171], [113, 117, 126], [51, 63, 80]];
  assert.deepEqual(fills.filter(color => fixture === "cond_format_theme_color3"
    ? expected.some(stop => stop.join() === color.join()) : color.join() !== "255,255,0"), fixture === "color-scale-no-rules" ? [] : expected);
  const pdf = PdfDocument.load(output);
  const glyphs = Array.from({ length: pdf.pageCount }, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat();
  for (const value of ["1", "2", "3"]) assert.equal(glyphs.filter(glyph => glyph.unicode === value).length, 5);
  assert.equal(fills.filter(color => color.join() === "255,255,0").length, 3);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  assert.equal((await runSofficeFileCli(args, { filesystem:fs, stdout: { async write() {} }, stderr: { async write() {} } })).exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), output);
  assert.equal((await runSofficeCli(["--convert-to", "csv", "/input.xlsx"], files)).exitCode, 0);
  assert.equal(new TextDecoder().decode(files.get("/input.csv")), ",,,,,,,,,\n,,,,,,,,,\n,1,,1,,1,,1,,1\n,2,,2,,2,,2,,2\n,3,,3,,3,,3,,3\n");
  assert.deepEqual(files.get("/input.xlsx"), input);
});

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
for (const type of ["num", "percent", "percentile", "formula"]) it(`interpolates three stops with ${type} thresholds across disjoint ranges`, async () => {
  const entries = { ...xlsxMetadata("Sheet1"),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData>${[0, 2, 4, 6, 8, 100].map((value, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${value}</v></c></row>`).join("")}</sheetData><conditionalFormatting sqref="A1:A3 A3:A5"><cfRule type="colorScale" priority="1"><colorScale><cfvo type="min"/><cfvo type="${type}" val="${type === "formula" ? "$A$3" : type === "num" ? 4 : 50}"/><cfvo type="max"/><color rgb="FFFF0000"/><color rgb="FF00FF00"/><color rgb="FF0000FF"/></colorScale></cfRule></conditionalFormatting></worksheet>` };
  const files = new Map([["/input.xlsx", createStoredZipArchive(Object.fromEntries(Object.entries(entries).map(([name, text]) => [name, new TextEncoder().encode(text)])))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(colors(files.get("/input.pdf")!), [[255, 0, 0], [128, 127, 0], [0, 255, 0], [0, 128, 127], [0, 0, 255]]);
});

for (const stop of [false, true]) it(`honors higher-priority fills and stopIfTrue=${stop}`, async () => {
  const entries = { ...xlsxMetadata("Sheet1"),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><cellXfs><xf/></cellXfs><dxfs><dxf><font><b/></font>${stop ? "" : '<fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill>'}</dxf></dxfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2"><v>2</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>text</t></is></c></row><row r="4"><c r="A4"/></row></sheetData><conditionalFormatting sqref="A1:A1048576"><cfRule type="colorScale" priority="2"><colorScale><cfvo type="min"/><cfvo type="max"/><color rgb="FFFF0000"/><color rgb="FF0000FF"/></colorScale></cfRule><cfRule type="cellIs" operator="equal" priority="1" dxfId="0" stopIfTrue="${stop}"><formula>1</formula></cfRule></conditionalFormatting></worksheet>` };
  const files = new Map([["/input.xlsx", createStoredZipArchive(Object.fromEntries(Object.entries(entries).map(([name, text]) => [name, new TextEncoder().encode(text)])))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(colors(files.get("/input.pdf")!), stop ? [[0, 0, 255]] : [[255, 255, 0], [0, 0, 255]]);
  assert.ok(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.find(g => g.unicode === "1")?.fontName?.includes("Bold"));
});
