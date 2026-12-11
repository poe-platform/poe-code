import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/MAX_MIN.xlsx, H51/H52 cache numeric zero.
it("round-trips MIN/MAX omitted operands without coercing blank references", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["MAX(,-1)", "n", 0], ["MIN(,5)", "n", 0],
    ["MAX(-1,)", "n", 0], ["MIN(5,)", "n", 0],
    ["MAX(-2,,-1)", "n", 0], ["MIN(5,,6)", "n", 0],
    ["MAX(,,)", "n", 0], ["MIN(,,)", "n", 0],
    ["MAX(A1,-1)", "n", -1], ["MIN(A1,5)", "n", 5],
    ["MAX(-1,A1:A3)", "n", -1], ["MIN(5,A1:A3)", "n", 5],
    ["MAX(0,-1)", "n", 0], ["MIN(5,0)", "n", 0],
    ["MAX()", "n", 0], ["MIN()", "n", 0],
    ["MAX(-1)", "n", -1], ["MIN(5)", "n", 5],
    ["MAX(-3,-2,-1)", "n", -1], ["MIN(5,6,7)", "n", 5],
    ["MAX(,1/0)", "e", 7], ["MIN(,1/0)", "e", 7],
    ["AVERAGE(,5)", "n", 5], ["COUNT(,5)", "n", 1]
  ] as const;
  const sheet = utils.aoa_to_sheet([[null, "unchanged"], [null, true], [null, 0]]);
  for (const [row, [formula]] of cases.entries()) sheet[`D${row + 1}`] = { t: "n", f: formula };
  sheet["!ref"] = `A1:D${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  let book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const calculated = recalculateWorkbook(book, context, true);
    const output = await createXlsxWriter("2008")(calculated, [], context);
    expect(book).toEqual(original);
    const saved = read(output).Sheets.Checks!;
    for (const [row, [f, t, v]] of cases.entries()) expect(saved[`D${row + 1}`]).toMatchObject({ f, t, v });
    for (const address of ["A1", "A2", "A3"]) expect(saved[address]).toBeUndefined();
    for (const address of ["B1", "B2", "B3"]) expect(saved[address]).toMatchObject(sheet[address]!);
    book = await readXlsx(output, context);
    for (const { row, column, formula, value, formulaGroup } of calculated.sheets[0]!.cells.filter(cell => cell.formula)) {
      const restored = book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!;
      expect(restored).toMatchObject({ formula, value });
      expect(restored.formulaGroup).toEqual(formulaGroup);
    }
  }
});
