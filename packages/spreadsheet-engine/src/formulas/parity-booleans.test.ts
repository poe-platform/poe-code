import { describe, expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

describe.each(["ISODD", "ISEVEN"])("%s operand types", name => {
  // Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // INFORMATION/ISREF_ISFORMULA_ISODD_ISEVEN.xlsx, ISODD_ISEVEN!B15:C16.
  it.each(["TRUE", "FALSE", "TRUE()", "FALSE()", "1=1", "1=2", "A1", "A2", "A3", "A4"])(
    "rejects boolean operand %s", operand => {
      const book: Workbook = { sheets: [{ id: "s", name: "Sheet", cells: [
        { row: 0, column: 0, value: { kind: "boolean", value: true } },
        { row: 1, column: 0, value: { kind: "boolean", value: false } },
        { row: 2, column: 0, formula: "=TRUE()", value: { kind: "blank" } },
        { row: 3, column: 0, formula: "=FALSE()", value: { kind: "blank" } },
        { row: 0, column: 1, formula: `=${name}(${operand})`, value: { kind: "blank" } }
      ] }] };
      const result = recalculateWorkbook(book, context, true);
      expect(result.sheets[0]!.cells.find(cell => cell.column === 1)!.value)
        .toEqual({ kind: "error", value: "#VALUE!" });
    }
  );

  it.each([
    ["3", true], ["2.9", false], ["-3", true], ["-2.9", false],
    ["-3.9", true], ["0", false], ["0.9", false], ["-0.9", false],
    ['"3"', true], ['"2.9"', false], ['"-3"', true], ['"-2.9"', false],
    ["A1", true], ["A2", false], ["A3", false]
  ] as const)("preserves parity for %s", (operand, odd) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "3" } },
      { row: 1, column: 0, value: { kind: "string", value: "-2.9" } },
      { row: 0, column: 1, formula: `=${name}(${operand})`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.find(cell => cell.column === 1)!.value)
      .toEqual({ kind: "boolean", value: name === "ISODD" ? odd : !odd });
  });

  it("propagates operand errors", () => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 0, column: 0, formula: `=${name}(NA())`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#N/A" });
  });
});
