import { describe, expect, it } from "vitest";
import type { Cell } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};
function calculate(formula: string, cells: Cell[] = []) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 2, formula, value: { kind: "blank" } }, ...cells
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
}

describe.each(["WORKDAY", "WORKDAY.INTL"])("%s input types", name => {
  it.each(["TRUE,1", "FALSE,1", "45667,TRUE", "45667,FALSE"])("rejects literal boolean arguments: %s", args => {
    expect(calculate(`=${name}(${args})`)).toEqual({ kind: "error", value: "#VALUE!" });
  });

  it.each([
    [true, 0], [false, 0], [true, 1], [false, 1]
  ] as const)("rejects boolean %s in argument %i from stored and formula cells", (value, argument) => {
    for (const formula of [undefined, value ? "=1=1" : "=1=0"]) {
      const cells: Cell[] = [
        { row: 0, column: 0, value: { kind: "number", value: 45667 } },
        { row: 0, column: 1, value: { kind: "number", value: 1 } }
      ];
      cells[argument] = { row: 0, column: argument, ...(formula ? { formula } : {}),
        value: formula ? { kind: "blank" } : { kind: "boolean", value } };
      expect(calculate(`=${name}(A1,B1)`, cells)).toEqual({ kind: "error", value: "#VALUE!" });
      expect(calculate(`=IF(ISERROR(${name}(A1,B1)),"Rejected","Accepted")`, cells))
        .toEqual({ kind: "string", value: "Rejected" });
    }
  });

  it.each([[1, 45670], [-1, 45666], [0, 45667]])("preserves numeric day count %i", (days, value) => {
    expect(calculate(`=${name}(A1,B1)`, [
      { row: 0, column: 0, value: { kind: "number", value: 45667 } },
      { row: 0, column: 1, value: { kind: "number", value: days } }
    ])).toEqual({ kind: "number", value });
  });

  it.each(["1/0,1", "45667,1/0"])("propagates errors: %s", args => {
    expect(calculate(`=${name}(${args})`)).toEqual({ kind: "error", value: "#DIV/0!" });
  });
});

it.each(["NETWORKDAYS", "NETWORKDAYS.INTL"])("preserves %s boolean coercion", name => {
  expect(calculate(`=${name}(TRUE,2)`)).toEqual({ kind: "number", value: 2 });
  expect(calculate(`=${name}(2,TRUE)`)).toEqual({ kind: "number", value: -2 });
  expect(calculate(`=${name}(FALSE,2)`)).toEqual({ kind: "error", value: "#NUM!" });
  expect(calculate(`=${name}(2,FALSE)`)).toEqual({ kind: "error", value: "#NUM!" });
});
