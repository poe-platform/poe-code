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

it.each([
  ["QUOTIENT(A1,2)", "#VALUE!"],
  ["QUOTIENT(6,A1)", "#VALUE!"],
  ["QUOTIENT(A2,A1)", "#VALUE!"],
  ["QUOTIENT(A2,2)", "#VALUE!"],
  ["QUOTIENT(6,A2)", "#VALUE!"],
  ["QUOTIENT(TRUE,2)", "#VALUE!"],
  ["QUOTIENT(6,FALSE)", "#VALUE!"],
  ["QUOTIENT(1=1,2)", "#VALUE!"],
  ["QUOTIENT(A1:A1,2)", "#VALUE!"],
  ["ERROR.TYPE(QUOTIENT(A1,2))", 3],
  ["IFERROR(QUOTIENT(6,A1),42)", 42],
  ["QUOTIENT(6,2)", 3],
  ["QUOTIENT(-7,2)", -3],
  ["QUOTIENT(7,-2)", -3],
  ["QUOTIENT(-7,-2)", 3],
  ["QUOTIENT(6,0)", "#DIV/0!"],
  ['QUOTIENT("6","2")', 3],
  ['QUOTIENT("invalid",2)', "#VALUE!"],
  ["QUOTIENT(1/0,2)", "#DIV/0!"],
  ["QUOTIENT(6,1/0)", "#DIV/0!"],
  ["MOD(TRUE,TRUE)", 0],
  ["MOD(A2,A1)", 0],
  ["ODF.QUOTIENT(A1,2)", 0],
  ["ODF.QUOTIENT(6,A1)", 6],
  ["ODF.QUOTIENT(6,A2)", "Err:502"],
  ["ODF.QUOTIENT(6,0)", "Err:502"]
] as const)("evaluates %s without changing other numeric coercion", (formula, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: { kind: "boolean", value: true } },
    { row: 1, column: 0, value: { kind: "boolean", value: false } },
    { row: 0, column: 1, formula: "=" + formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context);
  expect(result.sheets[0]!.cells[2]!.value).toEqual({
    kind: typeof value === "number" ? "number" : "error", value
  });
});

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// MATH_AND_TRIGONOMETRY/MOD_QUOTIENT.xlsx, DATEVALUE!D39:D40.
it("roundtrips QUOTIENT Boolean errors with live Excel formulas and unchanged input types", async () => {
  const cases = [
    ["QUOTIENT(A1,2)", "e", 15],
    ["QUOTIENT(6,A1)", "e", 15],
    ["QUOTIENT(A2,A1)", "e", 15],
    ["QUOTIENT(6,A2)", "e", 15],
    ["QUOTIENT(A3,A4)", "n", 3],
    ["QUOTIENT(-7,A4)", "n", -3],
    ["QUOTIENT(6,0)", "e", 7],
    ["MOD(TRUE,TRUE)", "n", 0],
    ["MOD(A2,A1)", "n", 0],
    ["ERROR.TYPE(QUOTIENT(A1,2))", "n", 3]
  ] as const;
  const sheet = utils.aoa_to_sheet([[true], [false], [6], [2]]);
  for (const [row, [f]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false });
  let book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const saved = read(bytes).Sheets.Checks!;
    for (const [row, [f, t, v]] of cases.entries()) {
      expect(saved[`B${row + 1}`], f).toMatchObject({ f, t, v });
    }
    for (const address of ["A1", "A2", "A3", "A4"]) {
      const { t, v } = sheet[address]!;
      expect(saved[address], address).toMatchObject({ t, v });
    }
    book = await readXlsx(bytes, context);
    for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) {
      expect(cell.cachedResult).toEqual(cell.value);
      expect(cell.formulaDirty).toBe(false);
    }
  }
});
