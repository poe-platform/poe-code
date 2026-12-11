import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ["=SLN(100,2,0)", "#DIV/0!"], ["=SLN(100,2,B1)", "#DIV/0!"],
  ["=SLN(100,2,)", "#DIV/0!"], ["=SLN(100,100,0)", "#DIV/0!"],
  ["=SLN(100,0,0)", "#DIV/0!"], ["=SLN(100,2,-1)", "#NUM!"],
  ["=SLN(100,2,#N/A)", "#N/A"], ["=SLN(100,5,5)", 19],
  ["=SLN(100,0,4)", 25]
] as const)("calculates %s", (formula, value) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Finance", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof value === "number"
    ? { kind: "number", value } : { kind: "error", value });
});

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/FINANCIAL/SLN_SYD.xlsx, Sheet1!E19 caches #DIV/0! for blank life.
it("saves SLN division errors while preserving formulas, inputs, and the valid control", async () => {
  const input = await readFile(new URL("./fixtures/sln-zero-life.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(3);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Finance!;
  const after = read(bytes, { sheetStubs: true }).Sheets.Finance!;
  for (const [index, value] of [7, 7, 19].entries()) {
    const row = index + 2;
    // XLSX error code 7 is #DIV/0!; the control remains a number.
    expect(after[`D${row}`]).toMatchObject({ t: row < 4 ? "e" : "n", v: value, f: before[`D${row}`]!.f });
    for (const column of ["A", "B", "C"]) {
      expect(after[`${column}${row}`]?.t).toBe(before[`${column}${row}`]?.t);
      expect(after[`${column}${row}`]?.v).toBe(before[`${column}${row}`]?.v);
    }
  }
});
