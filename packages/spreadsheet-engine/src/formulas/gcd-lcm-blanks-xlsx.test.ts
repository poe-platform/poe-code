import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/LCM_GCD.xlsx,
// LCM_GCD!D34/E34 (#N/A) and D13/E13 (#VALUE!).
// GCD_LCM.xlsx I13/J13 cache numeric zero for the entirely blank G13:H13 range.
it("round-trips GCD/LCM omitted operands, blank references, and numeric zeros with typed caches", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["GCD(,5)", "e", 42], ["LCM(,5)", "e", 42],
    ["GCD(A1,A2,A3)", "e", 15], ["LCM(A1,A2,A3)", "e", 15],
    ["GCD(A1:A3)", "n", 0], ["LCM(A1:A3)", "n", 0],
    ["GCD(A1:A1048576)", "n", 0], ["LCM(A1:A1048576)", "n", 0],
    ["_xlfngnumeric.GCD(A1:A3)", "e", 15], ["_xlfngnumeric.LCM(A1:A3)", "e", 15],
    ["GCD(A1:A3,5)", "n", 5], ["LCM(A1:A3,5)", "n", 5],
    ["GCD(A1:A3,0)", "n", 0], ["LCM(A1:A3,0)", "n", 0],
    ["GCD(A1:A3,-1)", "e", 36], ["LCM(A1:A3,-1)", "e", 36],
    ["GCD(A1:A3,NA())", "e", 42], ["LCM(A1:A3,NA())", "e", 42],
    ["GCD(A1:A3,)", "e", 42], ["LCM(A1:A3,)", "e", 42],
    ["GCD(A1:A3,12,18)", "n", 6], ["LCM(A1:A3,12,18)", "n", 36],
    ["GCD(A1,5)", "n", 5], ["LCM(A1,5)", "n", 5],
    ["GCD(0,6)", "n", 6], ["LCM(0,6)", "n", 0]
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
