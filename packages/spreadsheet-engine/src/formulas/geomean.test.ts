import { describe, expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/GEOMEAN.xlsx, Sheet1!E11/G11/M15.
describe("GEOMEAN empty samples", () => {
  it.each([
    ["GEOMEAN(A1:A3)", "#NUM!"], ["GEOMEAN(C1:C2)", "#NUM!"],
    ["GEOMEAN(A1,A2)", "#NUM!"], ["GEOMEAN(A6)", "#NUM!"],
    ['GEOMEAN("x")', "#VALUE!"], ['GEOMEAN("2")', 2],
    ["GEOMEAN(A4:A5)", 4], ["GEOMEAN(A1:A6)", 4],
    ["GEOMEAN(0)", "#NUM!"], ["GEOMEAN(-2)", "#NUM!"],
    ["GEOMEAN(TRUE)", 1], ["GEOMEAN(FALSE)", "#NUM!"],
    ["GEOMEAN(NA())", "#N/A"], ["GEOMEAN(A7)", "#N/A"],
    ["GEOMEAN()", "#DIV/0!"],
    ["AVERAGE(C1:C2)", "#DIV/0!"], ["HARMEAN(C1:C2)", "#DIV/0!"],
    ["MEDIAN(C1:C2)", "#N/A"], ["MODE(C1:C2)", "#N/A"],
    ["COUNT(C1:C2)", 0], ["MIN(C1:C2)", 0], ["MAX(C1:C2)", 0]
  ] as const)("evaluates %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "x" } },
      { row: 1, column: 0, value: { kind: "boolean", value: true } },
      { row: 2, column: 0, value: { kind: "blank" } },
      { row: 3, column: 0, value: { kind: "number", value: 2 } },
      { row: 4, column: 0, value: { kind: "number", value: 8 } },
      { row: 5, column: 0, value: { kind: "string", value: "2" } },
      { row: 6, column: 0, value: { kind: "error", value: "#N/A" } },
      { row: 0, column: 1, value: { kind: "blank" }, formula: `=${formula}` }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual(
      typeof expected === "number" ? { kind: "number", value: expected } : { kind: "error", value: expected }
    );
  });
});
