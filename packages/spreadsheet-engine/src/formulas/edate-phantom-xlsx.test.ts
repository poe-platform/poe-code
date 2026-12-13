import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel cache: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATE_AND_TIME/DATE_around_1900.xlsx, Sheet1!B13.
// Nonzero shifts from serial 60 are not qualified by that workbook.
it.each([false, true])("round-trips EDATE's zero-month phantom normalization (date1904=%s)", async date1904 => {
  const sheet = utils.aoa_to_sheet([[60], [59], [61], [0]]);
  const formulas = ["EDATE(A1,0)", "EDATE(A2,0)", "EDATE(A3,0)", "EDATE(A4,0)", "EDATE(DATE(2024,1,31),1)"];
  const expected = date1904 ? [60, 59, 61, 0, 43889] : [59, 59, 61, 0, 45351];
  formulas.forEach((f, row) => { sheet[`B${row + 1}`] = { t: "n", f }; });
  sheet.C1 = { t: "s", f: 'B1&"|ok"' };
  sheet["!ref"] = "A1:C5";
  const source = utils.book_new();
  source.Workbook = { WBProps: { date1904 } };
  utils.book_append_sheet(source, sheet, "Dates");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) expect(cell.value).toEqual({ kind: "blank" });
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = read(bytes).Sheets.Dates!;
  formulas.forEach((f, row) => expect(saved[`B${row + 1}`]).toMatchObject({ f, t: "n", v: expected[row] }));
  expect(saved.C1).toMatchObject({ f: 'B1&"|ok"', t: "s", v: `${expected[0]}|ok` });
  for (let row = 1; row <= 4; row++) expect(saved[`A${row}`]).toMatchObject({ t: "n", v: sheet[`A${row}`]!.v });
  const xml = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const b1 = xml.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children)
    .find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === "B1"))!;
  expect(b1.children.find(node => node.localName === "v")!.text).toBe(String(expected[0]));
  expect(b1.children.find(node => node.localName === "f")!.text).toBe(formulas[0]);
});

it("preserves native EDATE and EOMONTH rejection of the phantom date", () => {
  for (const [formula, value] of [["EDATE(60,0)", "#NUM!"], ["EOMONTH(60,0)", "#VALUE!"]] as const) {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Dates", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value });
  }
});
