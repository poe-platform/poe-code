import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRel = "http://schemas.openxmlformats.org/package/2006/relationships";
const numbers = '<row r="1"><c r="A1"><v>1.005</v></c></row><row r="2"><c r="A2"><v>1.004</v></c></row>';
const header = '<headerFooter><oddHeader>&amp;C&amp;A &amp;P/&amp;N</oddHeader></headerFooter>';

function workbook(sheets: { cells?: string; extra?: string; hidden?: boolean }[], parts: Record<string, string> = {}, names = ""): Uint8Array {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Sheet1"),
    "xl/workbook.xml": `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets>${sheets.map((sheet, i) =>
      `<sheet name="Sheet${i + 1}" sheetId="${i + 1}" r:id="sheet${i + 1}"${sheet.hidden ? ' state="hidden"' : ""}/>`).join("")}</sheets>${names}</workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${packageRel}"><Relationship Id="styles" Type="${rel}/styles" Target="styles.xml"/>${sheets.map((_, i) =>
      `<Relationship Id="sheet${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}</Relationships>`,
    ...Object.fromEntries(sheets.map((sheet, i) => [`xl/worksheets/sheet${i + 1}.xml`,
      `<worksheet xmlns="${ns}" xmlns:r="${rel}"><dimension ref="A1"/><sheetData>${sheet.cells ?? ""}</sheetData><pageSetup paperSize="9"/>${sheet.extra ?? ""}</worksheet>`])),
    ...parts
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}

async function convert(input: Uint8Array, route = "async", extension = "xlsx"): Promise<PdfDocument> {
  const inputPath = `/input.${extension}`;
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", inputPath];
  if (route === "file") {
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, inputPath, input);
    let stderr = "";
    const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(filesystem, inputPath), input);
    return PdfDocument.load(await readFuseFile(filesystem, "/out/input.pdf"));
  }
  const files = new Map([[inputPath, input]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get(inputPath), input);
  return PdfDocument.load(files.get("/out/input.pdf")!);
}

for (const route of ["async", "file"]) it(`omits two unused XLSX tabs from PDF (${route})`, async () => {
  const pdf = await convert(workbook([{ cells: numbers }, {}, {}]), route);
  assert.equal(pdf.pageCount, 1);
  assert.ok(pdf.extractText().includes("1.005"));
  assert.ok(pdf.extractText().includes("1.004"));
  const page = pdf.getPage(0);
  assert.ok(Math.abs(page.width - 595.28) < 0.1);
  assert.ok(Math.abs(page.height - 841.89) < 0.1);
});

it("keeps sheet order and continuous header numbering while skipping empty and hidden sheets", async () => {
  const pdf = await convert(workbook([{ extra: header }, { cells: numbers, extra: header },
    { cells: numbers, hidden: true }, { extra: header }, { cells: numbers, extra: header }]));
  assert.equal(pdf.pageCount, 2);
  assert.ok(pdf.getPage(0).extractText().includes("Sheet2 1/2"));
  assert.ok(pdf.getPage(1).extractText().includes("Sheet5 2/2"));
});

it("omits allocated blank cells without printable formatting", async () => {
  const pdf = await convert(workbook([{ cells: numbers }, { cells: '<row r="1"><c r="A1" s="0"/></row>' }]));
  assert.equal(pdf.pageCount, 1);
});

it("retains explicitly printed empty sheets and blank cells with fills or borders", async () => {
  const styles = `<styleSheet xmlns="${ns}"><fonts><font/></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/></patternFill></fill></fills><borders><border/><border><bottom style="thin"><color rgb="FF000000"/></bottom></border></borders><cellXfs><xf fontId="0" fillId="0" borderId="0"/><xf fontId="0" fillId="1" borderId="0"/><xf fontId="0" fillId="0" borderId="1"/></cellXfs></styleSheet>`;
  const pdf = await convert(workbook([{ cells: numbers }, {},
    { cells: '<row r="1"><c r="A1" s="1"/></row>' }, { cells: '<row r="1"><c r="A1" s="2"/></row>' }, {}],
  { "xl/styles.xml": styles }, '<definedNames><definedName name="_xlnm.Print_Area" localSheetId="1">Sheet2!$A$1:$B$2</definedName></definedNames>'));
  assert.equal(pdf.pageCount, 4);
  assert.equal(pdf.getPage(1).evaluateDisplayList().paths.length, 0);
  assert.ok(pdf.getPage(2).evaluateDisplayList().paths.some(path => path.fillColor?.g === 1));
  assert.ok(pdf.getPage(3).evaluateDisplayList().paths.some(path => path.strokeColor));
});

it("retains a drawing-only sheet whose chart reads another sheet", async () => {
  const pdf = await convert(workbook([{ cells: numbers }, {}, { extra: '<drawing r:id="drawing"/>' }, {}], {
    "xl/worksheets/_rels/sheet3.xml.rels": `<Relationships xmlns="${packageRel}"><Relationship Id="drawing" Type="${rel}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`,
    "xl/drawings/drawing1.xml": `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${rel}"><xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:row>0</xdr:row></xdr:from><xdr:to><xdr:col>4</xdr:col><xdr:row>12</xdr:row></xdr:to><xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="chart"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor></xdr:wsDr>`,
    "xl/drawings/_rels/drawing1.xml.rels": `<Relationships xmlns="${packageRel}"><Relationship Id="chart" Type="${rel}/chart" Target="../charts/chart1.xml"/></Relationships>`,
    "xl/charts/chart1.xml": '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:pieChart><c:ser><c:val><c:numRef><c:f>Sheet1!$A$1:$A$2</c:f></c:numRef></c:val></c:ser></c:pieChart></c:plotArea></c:chart></c:chartSpace>'
  }));
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 0);
  assert.equal(pdf.getPage(1).evaluateDisplayList().images.length, 1);
});

it("keeps one fallback page when every visible sheet is unused", async () => {
  const pdf = await convert(workbook([{ cells: numbers, hidden: true }, {}, {}]));
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.extractText().trim(), "");
});

// Apache POI (Apache-2.0), test-data/spreadsheet/SimpleWithPrintArea.xls
// at 52401ba0d834014c098a60873f24022ee401df3f; SHA256
// 576543ed6a61ca484b0cdec67c497a8bf42b5e4772c8d7cdf1daec1840eabacd.
it("omits XLS tabs with synthetic invalid print areas, including after XLSX conversion", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/SimpleWithPrintArea.xls", import.meta.url)));
  const files = new Map([["/input.xls", input]]);
  const result = await runSofficeCli(["--convert-to", "xlsx", "/input.xls"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const [bytes, extension] of [[input, "xls"], [files.get("/input.xlsx")!, "xlsx"]] as const) {
    const pdf = await convert(bytes, "async", extension);
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.extractText().trim(), "hi this is some text");
    assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [612, 792]);
  }
});

for (const expression of ["#REF!", "#NAME?", "42", "Sheet1!$A$1:$B$2", "Missing!$A$1", "[other.xlsx]Sheet2!$A$1"]) {
  it(`does not treat an unusable print area as sheet content: ${expression}`, async () => {
    const names = `<definedNames><definedName name="_xlnm.Print_Area" localSheetId="1">${expression}</definedName><definedName name="_xlnm.Print_Area" localSheetId="2">#REF!</definedName></definedNames>`;
    const pdf = await convert(workbook([{ cells: numbers }, {}, {}], {}, names));
    const control = await convert(workbook([{ cells: numbers }, {}, {}]));
    assert.equal(pdf.pageCount, control.pageCount);
    assert.equal(pdf.extractText(), control.extractText());
  });
}

for (const [expression, pages] of [["Sheet2!$A$1:$B$2", 2], ["(Sheet2!$A$1:$B$2,Sheet2!$D$1:$E$2)", 3]] as const) {
  it(`retains usable explicit print areas: ${expression}`, async () => {
    const pdf = await convert(workbook([{ cells: numbers }, {}, {}], {},
      `<definedNames><definedName name="_xlnm.Print_Area" localSheetId="1">${expression}</definedName></definedNames>`));
    assert.equal(pdf.pageCount, pages);
  });
}

for (const [format, zero] of [["@", "0"], ["0.00", "0.00"], ["yyyy-mm-dd", "1899-12-30"]]) {
  it(`prints allocated ${format} blanks like absent cells while retaining zero and decoration`, async () => {
    const styles = `<styleSheet xmlns="${ns}"><numFmts><numFmt numFmtId="164" formatCode="${format}"/></numFmts><fonts><font/></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/></patternFill></fill></fills><borders><border/><border><bottom style="thin"><color rgb="FF000000"/></bottom></border></borders><cellXfs><xf fontId="0" fillId="0" borderId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0"/><xf numFmtId="164" fontId="0" fillId="1" borderId="1"/></cellXfs></styleSheet>`;
    const parts = { "xl/styles.xml": styles };
    const first = '<c r="A1" t="inlineStr"><is><t>Categories</t></is></c>';
    const last = '<c r="C1" t="inlineStr"><is><t>Details</t></is></c>';
    const extra = '<cols><col min="2" max="2" style="1" width="20" customWidth="1"/></cols>';
    const allocated = await convert(workbook([{ cells: `<row r="1">${first}<c r="B1" s="1"/>${last}</row>`, extra }], parts));
    const absent = await convert(workbook([{ cells: `<row r="1">${first}${last}</row>`, extra }], parts));
    assert.equal(allocated.extractText(), absent.extractText());
    assert.deepEqual(allocated.extractText().trim().split("\n").filter(Boolean), ["Categories", "Details"]);

    const decorated = await convert(workbook([{ cells: '<row r="1"><c r="A1" s="2"/></row>',
      extra: '<mergeCells><mergeCell ref="A1:B1"/></mergeCells>' }], parts));
    assert.equal(decorated.extractText().trim(), "");
    const paths = decorated.getPage(0).evaluateDisplayList().paths;
    assert.ok(paths.some(path => path.fillColor?.g === 1));
    assert.ok(paths.some(path => path.strokeColor));

    const numeric = await convert(workbook([{ cells: '<row r="1"><c r="A1" s="1"><v>0</v></c></row>',
      extra: '<cols><col min="1" max="1" width="20" customWidth="1"/></cols>' }], parts));
    assert.equal(numeric.extractText().trim(), zero);
  });
}

it("keeps blank CSV fields and TEXT coercion when recalculating XLSX formulas", async () => {
  const input = workbook([{ cells: '<row r="1"><c r="A1" s="1"/><c r="B1"><f>TEXT(A1,"0.00")</f></c><c r="C1"><f>A1+1</f></c></row>' }]);
  const files = new Map([["/input.xlsx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "csv", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(files.get("/input.csv")), ',0.00,1\n');
  const pdf = await convert(input);
  assert.deepEqual(pdf.extractText().trim().split("\n").filter(Boolean), ["0.00", "1"]);
});
