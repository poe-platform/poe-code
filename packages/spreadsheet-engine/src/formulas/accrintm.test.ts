import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
// Excel cache: IronCalc FINANCIAL/ACCRINTM.xlsx, Sheet1!B15.
const cases = [
  ["ACCRINTM(DATE(2023,11,15),DATE(2024,3,15),0.1,1000,1)", 100 * 121 / 366],
  ["ACCRINTM(DATE(2023,11,15),DATE(2024,3,15),0.1,1000,3)", 100 * 121 / 365],
  ["ACCRINTM(DATE(2023,11,15),DATE(2024,3,15),0.1,1000,2)", 100 * 121 / 360],
  ["ACCRINTM(DATE(2023,11,15),DATE(2024,3,15),0.1,1000,0)", 100 * 120 / 360],
  ["ACCRINTM(DATE(2023,11,15),DATE(2024,3,15),0.1,1000,4)", 100 * 120 / 360],
  ["ACCRINTM(DATE(2023,12,31),DATE(2024,2,28),0.1,1000,1)", 100 * 59 / 365],
  ["ACCRINTM(DATE(2023,12,31),DATE(2024,2,29),0.1,1000,1)", 100 * 60 / 366],
  ["ACCRINTM(DATE(2024,3,15),DATE(2024,6,15),0.1,1000,1)", 100 * 92 / 366],
  ["ACCRINTM(DATE(2023,3,15),DATE(2023,6,15),0.1,1000,1)", 100 * 92 / 365],
  ["ACCRINTM(DATE(2024,3,15),DATE(2025,3,15),0.1,1000,1)", 100],
  ["ACCRINTM(DATE(2024,3,15),DATE(2024,3,15),0.1,1000,1)", 0]
] as const;

it.each(cases)("calculates %s with its maintained day-count convention", (formula, expected) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, 13) });
});

it("recalculates uncached ACCRINTM XLSX formulas and preserves formulas, numeric types and inputs", async () => {
  const source = utils.book_new();
  const sheet = utils.aoa_to_sheet([[45245, 45366, 0.1, 1000, 1]]);
  const formulas = [...cases.map(([formula]) => formula), "ACCRINTM(A1,B1,C1,D1,E1)"];
  formulas.forEach((f, row) => { sheet[`F${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:F${formulas.length}`;
  utils.book_append_sheet(source, sheet, "Checks");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  const calculated = recalculateWorkbook(book, context, true);
  const saved = read(await createXlsxWriter("2008")(calculated, [], context)).Sheets.Checks!;
  for (const [row, formula] of formulas.entries()) {
    expect(saved[`F${row + 1}`]).toMatchObject({
      f: formula, t: "n", v: expect.closeTo(cases[row]?.[1] ?? cases[0][1], 13)
    });
  }
  for (const address of ["A1", "B1", "C1", "D1", "E1"]) {
    expect(saved[address]).toMatchObject({ t: sheet[address]!.t, v: sheet[address]!.v });
  }
});
