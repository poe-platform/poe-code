import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

// Equivalent rules to Apache POI's WithConditionalFormatting.xlsx.
for (const value of [6, 2]) it(`prints differential font colors and emphasis with A8=${value}`, async () => {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("CF"),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><fonts><font/><font><color rgb="FFFF0000"/></font></fonts><cellXfs><xf fontId="0"/><xf fontId="1"/></cellXfs><dxfs>
      <dxf><font><b/><color rgb="FF00B050"/></font></dxf>
      <dxf><font><b/><i/><color rgb="FFFF0000"/></font></dxf>
      <dxf><font><b/><i/><color rgb="FFFF0000"/></font><fill><patternFill><bgColor rgb="FFCCFFFF"/></patternFill></fill></dxf>
    </dxfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><cols><col min="1" max="3" width="20" customWidth="1"/></cols><sheetData>
      <row r="3"><c r="A3"><v>5</v></c></row>
      <row r="4"><c r="A4"><v>-6</v></c><c r="C4" s="1" t="inlineStr"><is><t>direct</t></is></c></row>
      <row r="5"><c r="A5"><v>4</v></c></row>
      <row r="8"><c r="A8"><v>${value}</v></c></row>
      <row r="9"><c r="B9" t="inlineStr"><is><t>A8 &gt; 5</t></is></c></row>
      </sheetData><conditionalFormatting sqref="A1:A8">
        <cfRule type="cellIs" operator="greaterThan" priority="1" dxfId="0"><formula>3</formula></cfRule>
        <cfRule type="cellIs" operator="lessThan" priority="2" dxfId="1"><formula>-3</formula></cfRule>
      </conditionalFormatting><conditionalFormatting sqref="B9"><cfRule type="expression" priority="3" dxfId="2"><formula>$A$8&gt;5</formula></cfRule></conditionalFormatting></worksheet>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const files = new Map([["/input.xlsx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  const green = display.glyphs.filter(g => Math.round(g.color.g * 255) === 176 && g.color.r === 0 && Math.round(g.color.b * 255) === 80);
  assert.equal(green.map(g => g.unicode).join(""), value === 6 ? "546" : "54");
  assert.ok(green.every(g => g.fontName?.includes("Bold")));
  const red = display.glyphs.filter(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0);
  assert.equal(red.map(g => g.unicode).join(""), value === 6 ? "−6directA8 > 5" : "−6direct");
  const emphasized = red.filter(g => g.fontName?.includes("Bold") && g.fontName.includes("Italic"));
  assert.equal(emphasized.map(g => g.unicode).join(""), value === 6 ? "−6A8 > 5" : "−6");
  const fills = display.paths.filter(p => p.fillColor);
  assert.deepEqual(fills.map(p => [p.fillColor!.r, p.fillColor!.g, p.fillColor!.b]), value === 6 ? [[0.8, 1, 1]] : []);
  if (value === 2) {
    const plain = display.glyphs.filter(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0);
    assert.equal(plain.map(g => g.unicode).join(""), "2A8 > 5");
    assert.ok(plain.every(g => !g.fontName?.includes("Bold") && !g.fontName?.includes("Italic")));
  }
  assert.deepEqual(files.get("/input.xlsx"), input);
});

for (const stop of [false, true]) it(`merges conditional font colors by priority and stopIfTrue=${stop}`, async () => {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("CF"),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><fonts><font><color rgb="FF0000FF"/></font></fonts><cellXfs><xf fontId="0"/></cellXfs><dxfs>
      <dxf><font><color rgb="FF00B050"/></font></dxf><dxf><font><b/></font></dxf>
      <dxf><font><i/><color indexed="2"/></font><numFmt numFmtId="2" formatCode="0.00"/><fill><patternFill><bgColor rgb="FFCCFFFF"/></patternFill></fill></dxf>
    </dxfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c></row></sheetData>
      <conditionalFormatting sqref="A1:B1"><cfRule type="expression" priority="3" dxfId="2"><formula>TRUE()</formula></cfRule></conditionalFormatting>
      <conditionalFormatting sqref="A1"><cfRule type="expression" priority="1" dxfId="0"><formula>TRUE()</formula></cfRule></conditionalFormatting>
      <conditionalFormatting sqref="A1:B1"><cfRule type="expression" priority="2" dxfId="1" stopIfTrue="${stop}"><formula>TRUE()</formula></cfRule></conditionalFormatting>
    </worksheet>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  const files = new Map([["/input.xlsx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
  for (const [digit, rgb] of [["1", [0, 176, 80]], ["2", stop ? [0, 0, 255] : [255, 0, 0]]] as const) {
    const glyph = display.glyphs.find(g => g.unicode === digit)!;
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(c => Math.round(c * 255)), rgb);
  }
  assert.ok(display.glyphs.every(g => g.fontName?.includes("Bold")));
  assert.equal(display.glyphs.some(g => g.fontName?.includes("Italic")), !stop);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), stop ? "12" : "1.002.00");
  assert.equal(display.paths.filter(p => p.fillColor).length, stop ? 0 : 2);
});
