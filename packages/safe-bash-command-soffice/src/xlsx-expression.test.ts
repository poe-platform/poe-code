import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

// LibreOffice core sc/qa/unit/data/xlsx/cond_format_formula_listener.xlsx,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
for (const value of [1, 2]) for (const populated of [false, true]) {
  it(`prints ROW-dependent expression fills with A1=${value}, populated=${populated}`, async () => {
    const original = await readFile(new URL("./fixtures/cond_format_formula_listener.xlsx", import.meta.url));
    const entries = readZipArchiveEntries(original);
    const name = "xl/worksheets/sheet1.xml";
    let sheet = new TextDecoder().decode(entries.get(name)!);
    sheet = sheet.replace("<v>1</v>", `<v>${value}</v>`);
    if (populated) sheet = sheet.replace('<c r="A10" s="1"/>', '<c r="A10" s="1"><v>0</v></c>')
      .replace('<c r="A11" s="2"/>', '<c r="A11" s="2"><v>1</v></c>');
    // A value outside the rule keeps blank targets inside automatic print bounds.
    // Automatic print extents for trailing styled blanks are a separate issue.
    if (!populated) sheet = sheet.replace("</sheetData>", '<row r="12"><c r="A12"><v>3</v></c></row></sheetData>');
    entries.set(name, new TextEncoder().encode(sheet));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const files = new Map([["/input.xlsx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/input.xlsx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
    const fills = display.paths.filter(path => path.fillColor);
    assert.equal(fills.length, 1);
    assert.deepEqual(fills.map(path => [path.fillColor!.r, path.fillColor!.g, path.fillColor!.b]), [[91, 155, 213].map(channel => channel / 255)]);
    assert.ok(files.get("/input.xlsx") === input);
    const baseline = display.glyphs[0]!.baselineY - (value === 1 ? 10 : 9) * 15;
    const ys = fills[0]!.segments.flatMap(segment => segment.kind === "close" ? [] : segment.kind === "rect" ? [segment.y, segment.y + segment.height] : [segment.y]);
    assert.ok(Math.min(...ys) <= baseline && Math.max(...ys) >= baseline, "fill is on the matching row");

  });
}

for (const stop of [false, true]) it(`uses target columns and relative references with expression priority (stopIfTrue=${stop})`, async () => {
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Sheet1"),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><cellXfs><xf/></cellXfs><dxfs><dxf><fill><patternFill patternType="solid"><fgColor rgb="FF0000FF"/></patternFill></fill></dxf><dxf><numFmt numFmtId="2" formatCode="0.00"/><fill><patternFill patternType="solid"><fgColor rgb="FFFF0000"/></patternFill></fill></dxf></dxfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData><row r="10"><c r="B10"><v>2</v></c><c r="C10"><v>9</v></c><c r="D10"><v>4</v></c></row></sheetData><conditionalFormatting sqref="B10:D10"><cfRule type="cellIs" operator="greaterThan" priority="2" dxfId="1"><formula>0</formula></cfRule><cfRule type="expression" priority="1" dxfId="0" stopIfTrue="${stop}"><formula>AND(B10=COLUMN(),ROW(B10)=ROW())</formula></cfRule></conditionalFormatting></worksheet>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const files = new Map([["/input.xlsx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  const fills = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor);
  assert.deepEqual(fills.map(path => [path.fillColor!.r, path.fillColor!.g, path.fillColor!.b]), [[0, 0, 1], [1, 0, 0], [0, 0, 1]]);
  assert.deepEqual(pdf.extractText().trim().split(/\s+/), stop ? ["2", "9.00", "4"] : ["2.00", "9.00", "4.00"]);
});
