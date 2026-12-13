import { expect, it } from "vitest";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { createXlsxWriter, readXlsx } from "./xlsx.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 2, operations: 10000 }
};
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
function fixture(formula: string, first: string, second: string) {
  const parts = {
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData>
      <row r="1"><c r="A1"><f t="array" ref="A1:A2">${formula}</f>${first}</c><c r="B1"><f>SUM(A1:A2)</f><v>42</v></c></row>
      <row r="2">${second}</row></sheetData></worksheet>`
  };
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}

it("keeps complete cached arrays on load but recalculates when explicitly requested", async () => {
  const book = await readXlsx(fixture("{2;3}", "<v>40</v>", '<c r="A2"><v>2</v></c>'), context);
  const values = (force: boolean) => recalculateWorkbook(book, context, force).sheets[0]!.cells.map(cell => cell.value);
  expect(values(false)).toEqual([40, 42, 2].map(value => ({ kind: "number", value })));
  expect(values(true)).toEqual([2, 5, 3].map(value => ({ kind: "number", value })));
});

it("uses Excel IFERROR broadcasting from the published engine when importing arrays", async () => {
  const input = fixture("IFERROR({1;0}/{0;0},{7,8})", "<v>999</v>", '<c r="A2"><v>999</v></c>');
  let book = await readXlsx(input, context);
  for (let pass = 0; pass < 2; pass++) {
    const calculated = recalculateWorkbook(book, context, true);
    expect(calculated.sheets[0]!.cells.map(cell => cell.value))
      .toEqual([7, 14, 7].map(value => ({ kind: "number", value })));
    expect(book.sheets[0]!.formulaGroups![0]!.expression).toBe("=EXCEL.IFERROR({1;0}/{0;0},{7,8})");
    book = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  }
});

it.each([
  ["", '<c r="A2"><v>2</v></c>'],
  ["<v>40</v>", ""],
  ["<v>40</v>", '<c r="A2"/>']
])("recalculates arrays with incomplete caches (%s, %s)", async (first, second) => {
  const book = recalculateWorkbook(await readXlsx(fixture("{2;3}", first, second), context), context);
  for (const [row, column, value] of [[0, 0, 2], [1, 0, 3], [0, 1, 5]]) {
    expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)?.value)
      .toEqual({ kind: "number", value });
  }
});

it.each(["2006", "2008"] as const)("preserves cached Excel SORT and its namespace in %s", async edition => {
  const book = recalculateWorkbook(await readXlsx(fixture("_xlfn._xlws.SORT({2;1})", "<v>1</v>", '<c r="A2"><v>2</v></c>'), context), context);
  const bytes = await createXlsxWriter(edition)(book, [], context);
  expect(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")))
    .toContain("_xlfn._xlws.SORT({2;1})");
  expect(book.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 0)?.value).toEqual({ kind: "number", value: 1 });
  expect(book.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 0)?.value).toEqual({ kind: "number", value: 2 });
});
