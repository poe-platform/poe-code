import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("recalculates DISC in XLSX with numeric caches, live formulas, and unchanged inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Multi-year expectation independently cached in IronCalc's Apache-2.0 reference, Sheet1!F16:
  // https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/FINANCIAL/DISC.xlsx
  const cases = [
    ["DISC(A1,A2,A3,A4,1)", 0.1282764259425237],
    ["DISC(A1,A2,A3,A4,3)", (1 - 12.5 / 123) * 365 / 2558],
    ["DISC(A1,A2,A3,A4,2)", (1 - 12.5 / 123) * 360 / 2558],
    ["DISC(DATE(2023,12,31),DATE(2024,2,29),90,100,1)", .1 * 366 / 60],
    ["DISC(DATE(2024,3,1),DATE(2025,3,1),90,100,1)", .1],
    ["1/3", 1 / 3]
  ] as const;
  const sheet = utils.aoa_to_sheet([[46170], [48728], [12.5], [123], [true], ["unchanged"], [0.333333333333333], [0.333333333333334], [2]]);
  for (let row = 0; row < cases.length; row++) sheet[`B${row + 1}`] = { t: "n", f: cases[row]![0] };
  sheet.B7 = { t: "n", f: "1/0" };
  sheet["!ref"] = "A1:B9";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length + 1);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const original = structuredClone(book);
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(output).Sheets.Checks!;
  for (let row = 0; row < cases.length; row++) {
    const [f, expected] = cases[row]!;
    expect(after[`B${row + 1}`]).toMatchObject({ f, t: "n", v: expect.closeTo(expected, 14) });
  }
  expect(after.B7).toMatchObject({ f: "1/0", t: "e", v: 7 });
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.f) continue;
    expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
});
