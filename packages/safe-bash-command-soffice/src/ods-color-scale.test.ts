import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core sc/qa/unit/data/ods/colorscale.ods at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
it("prints all six ODS color scales with byte/file parity", async () => {
  const input = await readFile(new URL("./fixtures/colorscale.ods", import.meta.url));
  let reference: Uint8Array | undefined;
  for (const route of ["bytes", "file"]) {
    const files = new Map([["/input.ods", input]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.ods", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
    assert.equal(result.exitCode, 0);
    const output = route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(filesystem, "/input.pdf");
    if (reference) assert.deepEqual(output, reference);
    reference = output;
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 2);
    for (const page of [0, 1]) {
      const fills = pdf.getPage(page).evaluateDisplayList().paths.filter(path => path.fillColor);
      // Native Calc truncates each interpolated channel delta toward zero.
      const expected = page === 0 ? [
        [255, 0, 0], [255, 255, 0], [230, 51, 102],
        [170, 0, 85], [181, 255, 74], [204, 51, 102],
        [85, 0, 170], [75, 255, 180], [179, 51, 102],
        [0, 0, 255], [0, 255, 255], [153, 51, 102]
      ] : [
        [255, 0, 0], [255, 255, 0], [192, 32, 192],
        [153, 51, 0], [128, 0, 0], [128, 64, 128],
        [51, 102, 0], [92, 72, 0], [64, 96, 64],
        [0, 103, 51], [55, 145, 0], [0, 128, 0],
        [0, 52, 153], [19, 218, 0], [85, 86, 0],
        [0, 0, 255], [0, 255, 0], [170, 43, 0]
      ];
      assert.deepEqual(fills.map(path => [path.fillColor!.r, path.fillColor!.g, path.fillColor!.b].map(c => Math.round(c * 255))), expected);
      const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
      assert.equal(glyphs, page === 0 ? "Sheet1Page 11111222333444" : "Sheet2Page 22111222333444555666");
    }
  }
});

function workbook(values: (number | string | null)[], stops: [string, string | number, string][], reference = 2, staticFill = false): Uint8Array {
  const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0">
    <office:automatic-styles><style:style style:name="sheet" style:family="table"/><style:style style:name="cell" style:family="table-cell">${staticFill ? '<style:table-cell-properties fo:background-color="#ff0000"/>' : ''}</style:style></office:automatic-styles>
    <office:body><office:spreadsheet><table:table table:name="Sheet" table:style-name="sheet">
    ${values.map((value, index) => `<table:table-row><table:table-cell table:style-name="cell" ${typeof value === "number" ? `office:value-type="float" office:value="${value}"` : value === null ? '' : 'office:value-type="string"'}><text:p>${value ?? ''}</text:p></table:table-cell>${index === 0 ? `<table:table-cell office:value-type="float" office:value="${reference}"/>` : ''}</table:table-row>`).join('')}
    ${stops.length ? `<calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="Sheet.A1:Sheet.A1048576"><calcext:color-scale>${stops.map(([type, value, color]) => `<calcext:color-scale-entry calcext:type="${type}" calcext:value="${value}" calcext:color="${color}"/>`).join('')}</calcext:color-scale></calcext:conditional-format></calcext:conditional-formats>` : ''}
    </table:table></office:spreadsheet></office:body></office:document-content>`;
  return createStoredZipArchive({ mimetype: new TextEncoder().encode("application/vnd.oasis.opendocument.spreadsheet"), "content.xml": new TextEncoder().encode(xml) });
}

async function colors(input: Uint8Array): Promise<number[][]> {
  const files = new Map([["/input.ods", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor)
    .map(path => [path.fillColor!.r, path.fillColor!.g, path.fillColor!.b].map(c => Math.round(c * 255)));
}

it("recomputes extrema, percentiles and formula references, ignoring blank/text cells", async () => {
  const extrema: [string, string | number, string][] = [["minimum", 0, "#ff0000"], ["maximum", 0, "#0000ff"]];
  assert.deepEqual(await colors(workbook([0, 2, 4, null, "text"], extrema)), [[255, 0, 0], [128, 0, 127], [0, 0, 255]]);
  assert.deepEqual(await colors(workbook([-2, 2, 6], extrema)), [[255, 0, 0], [128, 0, 127], [0, 0, 255]]);
  assert.deepEqual(await colors(workbook([0, 2, 8], extrema)), [[255, 0, 0], [192, 0, 63], [0, 0, 255]]);
  const percentile: [string, string | number, string][] = [["minimum", 0, "#ff0000"], ["percentile", 50, "#008000"], ["maximum", 0, "#0000ff"]];
  assert.deepEqual(await colors(workbook([0, 2, 8], percentile)), [[255, 0, 0], [0, 128, 0], [0, 0, 255]]);
  assert.deepEqual(await colors(workbook([0, 2, 4, 8], percentile)), [[255, 0, 0], [85, 85, 0], [0, 103, 51], [0, 0, 255]]);
  assert.deepEqual(await colors(workbook([0, 2, 8], [["minimum", 0, "#ff0000"], ["percent", 50, "#008000"], ["maximum", 0, "#0000ff"]])), [[255, 0, 0], [128, 64, 0], [0, 0, 255]]);
  const formula: [string, string | number, string][] = [["number", 0, "#ff0000"], ["formula", "=2*[.B1]", "#0000ff"]];
  assert.deepEqual(await colors(workbook([0, 2, 4], formula, 2)), [[255, 0, 0], [128, 0, 127], [0, 0, 255]]);
  assert.deepEqual(await colors(workbook([0, 2, 4], formula, 4)), [[255, 0, 0], [192, 0, 63], [128, 0, 127]]);
  assert.deepEqual(await colors(workbook([1, 2, 3], [])), []);
  assert.deepEqual(await colors(workbook([1, 2, 3], [], 2, true)), [[255, 0, 0], [255, 0, 0], [255, 0, 0]]);
});

it("bounds whole-column color scales by stored cells and preserves repeated-percentile endpoints", async () => {
  const { readOdf } = await import("@poe-code/spreadsheet-format-ods/odf");
  const { defaultSsconvertLimits } = await import("@poe-code/spreadsheet-engine");
  const { calcPdf } = await import("./calc-pdf.js");
  const { calcFonts } = await import("./calc-fonts.js");
  const stops: [string, string | number, string][] = [["minimum", 0, "#ff0000"], ["percentile", 50, "#008000"], ["maximum", 0, "#0000ff"]];
  const input = workbook([1, 2, 2, 2], stops);
  assert.deepEqual(await colors(input), [[255, 0, 0], [0, 0, 255], [0, 0, 255], [0, 0, 255]]);
  const context = { fonts: calcFonts, signal: new AbortController().signal, limits: { ...defaultSsconvertLimits, cells: 5, workbookWork: 2000000 },
    own() {}, environment: { env: {}, locale: "C", timezone: "UTC" } };
  const book = await readOdf(input, context);
  assert.equal(book.sheets[0]!.cells.length, 5);
  await calcPdf.write!(book, [], context);
  await assert.rejects(() => calcPdf.write!(book, [], { ...context, limits: { ...context.limits, workbookWork: 1 } }));
});
