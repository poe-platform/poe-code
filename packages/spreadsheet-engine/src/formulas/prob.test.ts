import { describe, expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel caches #DIV/0! for paired text ranges in IronCalc's PROB.xlsx, Sheet1!O2:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/STATISTICAL/PROB.xlsx
describe("PROB numeric observations", () => {
  it.each([
    ["PROB(A1:A2,B1:B2,1)", "#DIV/0!"],
    ["PROB(A1:A2,B1:B2,1,2)", "#DIV/0!"],
    ["PROB(C1:C2,D1:D2,2)", 0.75],
    ["PROB(C1:C2,D1:D2,1,2)", 1],
    ["PROB(C1:C2,E1:E2,1,2)", "#NUM!"],
    ["PROB({1,2},{-0.25,1.25},1,2)", "#NUM!"],
    ["PROB({1,2},{0,1},1,2)", 1],
    ["PROB(C1:C2,D1:D2,3)", 0],
    ["PROB(A1:A2,B1,1)", "#N/A"],
    ["PROB(A1:A2,{1,#VALUE!},1)", "#VALUE!"]
  ] as const)("evaluates %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "Hi" } },
      { row: 1, column: 0, value: { kind: "string", value: "ho" } },
      { row: 0, column: 1, value: { kind: "string", value: "hi" } },
      { row: 1, column: 1, value: { kind: "string", value: "ho" } },
      { row: 0, column: 2, value: { kind: "number", value: 1 } },
      { row: 1, column: 2, value: { kind: "number", value: 2 } },
      { row: 0, column: 3, value: { kind: "number", value: 0.25 } },
      { row: 1, column: 3, value: { kind: "number", value: 0.75 } },
      { row: 0, column: 4, value: { kind: "number", value: 0.25 } },
      { row: 1, column: 4, value: { kind: "number", value: 0.5 } },
      { row: 0, column: 5, value: { kind: "blank" }, formula: `=${formula}` }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.find(cell => cell.column === 5)).toMatchObject({
      formula: `=${formula}`,
      value: typeof expected === "number" ? { kind: "number", value: expected } : { kind: "error", value: expected }
    });
  });
});
