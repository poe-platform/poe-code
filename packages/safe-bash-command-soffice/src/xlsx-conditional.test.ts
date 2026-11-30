import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const x14 = "http://schemas.microsoft.com/office/spreadsheetml/2009/9/main";
const xm = "http://schemas.microsoft.com/office/excel/2006/main";
for (const value of [1, 2, 3]) it(`prints x14 cross-sheet conditional fills for ${value} with byte/file parity`, async () => {
  const metadata = xlsxMetadata("Sheet1");
  const rule = (priority: number, formula: string, color: string) => `<x14:cfRule type="cellIs" priority="${priority}" operator="equal"><xm:f>${formula}</xm:f><x14:dxf><fill><patternFill><bgColor ${color}/></patternFill></fill></x14:dxf></x14:cfRule>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...metadata,
    "xl/workbook.xml": `<workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/><sheet name="Sheet2" sheetId="2" r:id="second"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": metadata["xl/_rels/workbook.xml.rels"].replace("</Relationships>", '<Relationship Id="second" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
    "xl/theme/theme1.xml": '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="Test"><a:accent1><a:srgbClr val="4F81BD"/></a:accent1></a:clrScheme></a:themeElements></a:theme>',
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData><row r="1"><c r="A1"><v>${value}</v></c><c r="B1"><v>${value}</v></c></row></sheetData><extLst><ext uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}" xmlns:x14="${x14}"><x14:conditionalFormattings><x14:conditionalFormatting xmlns:xm="${xm}">${rule(3, "Sheet2!$A$2", 'rgb="FFFF0000"')}${rule(2, "Sheet2!$A$1", 'theme="4"')}${rule(1, "Sheet2!$A$2", 'rgb="FF92D050"')}<xm:sqref>A1</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext></extLst></worksheet>`,
    "xl/worksheets/sheet2.xml": `<worksheet xmlns="${ns}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2"><v>2</v></c></row></sheetData></worksheet>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  let reference: Uint8Array | undefined;
  for (const route of ["bytes", "file"]) {
    const files = new Map([["/conditional.xlsx", input]]), filesystem = new MemoryFileSystem();
    await filesystem.writeFile("/conditional.xlsx", input);
    const args = ["--convert-to", "pdf", "/conditional.xlsx"];
    let stderr = "";
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "bytes" ? files.get("/conditional.pdf")! : await filesystem.readFile("/conditional.pdf");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 2);
    const display = pdf.getPage(0).evaluateDisplayList();
    const fills = display.paths.filter(path => path.fillColor);
    assert.equal(fills.length, value === 3 ? 0 : 1, "only matching A1 gets a fill, never B1");
    if (value !== 3) {
      const expected = value === 2 ? [146, 208, 80] : [79, 129, 189];
      const color = fills[0]!.fillColor!;
      assert.deepEqual([color.r, color.g, color.b].map(channel => Math.round(channel * 255)), expected);
    }
    assert.equal(pdf.getPage(1).evaluateDisplayList().paths.length, 0);
    if (reference) assert.deepEqual(output, reference);
    reference = output;
  }
});

it("relocates relative XLSX conditional references across a range without replacing cell styles", async () => {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Sheet1"),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><fonts><font><b/></font></fonts><cellXfs><xf fontId="0"/></cellXfs><dxfs><dxf><fill><patternFill patternType="solid"><fgColor rgb="FF92D050"/><bgColor indexed="64"/></patternFill></fill></dxf></dxfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData><row r="1"><c r="A1" s="0"><v>1</v></c><c r="B1"><v>1</v></c></row><row r="2"><c r="A2" s="0"><v>2</v></c><c r="B2"><v>3</v></c></row></sheetData><conditionalFormatting sqref="A1:A2"><cfRule type="cellIs" priority="1" operator="equal" dxfId="0"><formula>B1</formula></cfRule></conditionalFormatting></worksheet>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const files = new Map([["/relative.xlsx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/relative.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(files.get("/relative.pdf")!).getPage(0).evaluateDisplayList();
  const fills = display.paths.filter(path => path.fillColor);
  assert.equal(fills.length, 1, "A1=B1 matches, A2=B2 does not");
  assert.equal(Math.round(fills[0]!.fillColor!.g * 255), 208);
  assert.ok(display.glyphs.find(glyph => glyph.unicode === "1")?.fontName?.includes("Bold"));
});
