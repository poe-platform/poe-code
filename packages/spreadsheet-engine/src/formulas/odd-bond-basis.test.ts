import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function calculate(formula: string) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Finance", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
}

it.each([
  ["ODDFPRICE", "43891,51210,43845,44256,.075,.06,120,1"],
  ["ODDFYIELD", "43891,51210,43845,44256,.075,120,120,1"],
  ["ODDLPRICE", "43891,51210,43845,.075,.06,120,2"],
  ["ODDLYIELD", "43891,51210,43845,.075,120,120,2"]
])("restricts %s to Excel day-count bases", (name, args) => {
  for (const basis of [-1, 5, 5.9, 6]) {
    expect(calculate(`=${name}(${args},${basis})`), `basis ${basis}`)
      .toEqual({ kind: "error", value: "#NUM!" });
  }
  for (const basis of [0, 1, 2, 3, 4]) {
    expect(calculate(`=${name}(${args},${basis})`), `basis ${basis}`)
      .toMatchObject({ kind: "number" });
  }
  expect(calculate(`=${name}(${args},4.9)`)).toEqual(calculate(`=${name}(${args},4)`));
  expect(calculate(`=${name}(${args})`)).toEqual(calculate(`=${name}(${args},0)`));
});

// Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/FINANCIAL/PRICE_YIELD.xlsx,
// ODDFPRICE_ODDFYIELD!J4:K4 and ODDLPRICE_ODDLYIELD!I5:J5.
it.each([
  ["=ODDFPRICE(43891,47543,43845,44256,.08,.06,120,1,3)", 125.83100063105158],
  ["=ODDFYIELD(43891,47543,43845,44256,.08,125.83100063105158,120,1,3)", .059999999998543552],
  ["=ODDLPRICE(43891,47543,43845,.075,.02,120,2,4)", 162.34027777777777],
  ["=ODDLYIELD(43891,47543,43845,.075,162.34027777777777,120,2,4)", .020000000000000004]
] as const)("preserves Excel's valid-basis result for %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value: expect.closeTo(value, 10) });
});

it("saves #NUM! for basis five and the valid control while preserving XLSX formulas and inputs", async () => {
  const input = await readFile(new URL("./fixtures/odd-bond-basis.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(2);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  // Read the saved caches independently of the engine's XLSX reader.
  const before = read(input, { sheetStubs: true }).Sheets.Finance!;
  const after = read(bytes).Sheets.Finance!;
  for (const row of [2, 3]) {
    for (const column of ["A", "B", "C", "D", "E", "F", "G", "H", "I"]) {
      expect(after[`${column}${row}`]).toMatchObject({
        t: before[`${column}${row}`]!.t, v: before[`${column}${row}`]!.v
      });
    }
    expect(after[`J${row}`]!.f).toBe(before[`J${row}`]!.f);
  }
  expect(after.J2).toMatchObject({ t: "e", v: 36 }); // #NUM!, Excel reference J6.
  expect(after.J3).toMatchObject({ t: "n", v: expect.closeTo(125.83100063105158, 10) });
});
