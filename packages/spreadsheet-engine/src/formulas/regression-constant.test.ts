import { readFile } from "node:fs/promises";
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
const cases = [
  ["Positive", "LINEST({5;5;5},{1;2;3},TRUE,TRUE)", 1],
  ["Zero", "LINEST({0;0;0},{1;2;3},TRUE,TRUE)", 1],
  ["Negative", "LINEST({-5;-5;-5},{1;2;3},TRUE,TRUE)", 1],
  ["NoIntercept", "LINEST({5;5;5},{1;2;3},FALSE,TRUE)", 6 / 7],
  ["Ordinary", "LINEST({2;4;7},{1;2;3},TRUE,TRUE)", 75 / 76],
  ["Perfect", "LINEST({4;5;6},{1;2;3},TRUE,TRUE)", 1]
] as const;

it.each(cases)("returns R-squared for %s", (_name, formula, expected) => {
  const calculated = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: `=INDEX(${formula},3,1)`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(calculated.sheets[0]!.cells[0]!.value)
    .toEqual({ kind: "number", value: expect.closeTo(expected, 12) });
});

it.each([
  "LINEST({0;0;0},{1;2;3},FALSE,TRUE)",
  "LOGEST({1;1;1},{1;2;3},TRUE,TRUE)",
  "LOGREG({5;5;5},{1;2;3},TRUE,TRUE)"
])("preserves other zero-variation conventions for %s", formula => {
  const calculated = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: `=INDEX(${formula},3,1)`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(calculated.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#NUM!" });
});

it("preserves LINEST statistics, live formulas and array ranges through XLSX recalculation", async () => {
  const source = utils.book_new();
  for (const [name, formula] of cases) {
    const sheet = utils.aoa_to_sheet([[0]]);
    utils.sheet_set_array_formula(sheet, "A1:B5", formula);
    sheet.D1 = { t: "n", v: -1, f: `INDEX(${formula},3,1)` };
    sheet["!ref"] = "A1:D5";
    utils.book_append_sheet(source, sheet, name);
  }
  const imported = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const calculated = recalculateWorkbook(imported, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = read(bytes), restored = await readXlsx(bytes, context);
  for (const [index, [name, formula, expected]] of cases.entries()) {
    const sheet = saved.Sheets[name]!;
    expect(sheet.A1).toMatchObject({ f: formula, F: "A1:B5" });
    expect(sheet.A3).toMatchObject({ t: "n", v: expect.closeTo(expected, 12), F: "A1:B5" });
    expect(sheet.D1).toMatchObject({ t: "n", v: expect.closeTo(expected, 12), f: `INDEX(${formula},3,1)` });
    expect(calculated.sheets[index]!.formulaGroups).toEqual(imported.sheets[index]!.formulaGroups);
    expect(restored.sheets[index]!.formulaGroups).toEqual(imported.sheets[index]!.formulaGroups);
    for (let row = 1; row <= 5; row++) for (const column of ["A", "B"]) {
      expect(sheet[`${column}${row}`]!.F).toBe("A1:B5");
    }
  }
  // Original Excel caches, IronCalc cbb40012; see fixtures/ironcalc-regression-NOTICE.md.
  const excel = read(await readFile(new URL("./fixtures/ironcalc-regression-linest-logest.xlsx", import.meta.url)));
  for (let row = 0; row < 5; row++) for (let column = 0; column < 2; column++) {
    const expected = excel.Sheets.LINEST![utils.encode_cell({ r: row + 49, c: column + 5 })]!;
    const actual = saved.Sheets.Positive![utils.encode_cell({ r: row, c: column })]!;
    expect(actual.t).toBe(expected.t);
    if (expected.t === "n") expect(actual.v).toBeCloseTo(expected.v as number, 12);
    else expect(actual.v).toBe(expected.v);
  }
});
