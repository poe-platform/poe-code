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

describe.each(["NETWORKDAYS", "NETWORKDAYS.INTL"])("%s input types", name => {
  it.each(["TRUE,61", "FALSE,61", "61,TRUE", "61,FALSE"])("rejects literal boolean dates: %s", args => {
    expect(calculate(`=${name}(${args})`)).toEqual({ kind: "error", value: "#VALUE!" });
  });

  it.each([
    [true, 0], [false, 0], [true, 1], [false, 1]
  ] as const)("rejects boolean %s in date argument %i from stored and formula cells", (value, argument) => {
    for (const formula of [undefined, value ? "=1=1" : "=1=0"]) {
      const cells: Cell[] = [
        { row: 0, column: 0, value: { kind: "number", value: 61 } },
        { row: 0, column: 1, value: { kind: "number", value: 61 } },
        { row: 0, column: 2, formula: `=${name}(A1,B1)`, value: { kind: "blank" } }
      ];
      cells[argument] = { row: 0, column: argument, ...(formula ? { formula } : {}),
        value: formula ? { kind: "blank" } : { kind: "boolean", value } };
      const result = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells }] }, context, true);
      expect(result.sheets[0]!.cells).toMatchObject([
        ...cells.slice(0, 2).map(cell => cell.column === argument
          ? { ...cell, value: { kind: "boolean", value } } : cell),
        { ...cells[2], value: { kind: "error", value: "#VALUE!" } }
      ]);
    }
  });

  it.each([[1, 61, 44], [61, 1, -44], [61, 61, 1]])("preserves numeric dates %i to %i", (start, end, value) => {
    expect(calculate(`=${name}(A1,B1)`, [
      { row: 0, column: 0, value: { kind: "number", value: start } },
      { row: 0, column: 1, value: { kind: "number", value: end } }
    ])).toEqual({ kind: "number", value });
  });

  it.each([0, 1])("propagates an error from date argument %i", argument => {
    const cells: Cell[] = [
      { row: 0, column: 0, value: { kind: "number", value: 61 } },
      { row: 0, column: 1, value: { kind: "number", value: 61 } }
    ];
    cells[argument] = { row: 0, column: argument, formula: "=1/0", value: { kind: "blank" } };
    expect(calculate(`=${name}(A1,B1)`, cells)).toEqual({ kind: "error", value: "#DIV/0!" });
  });

  it("preserves weekend and holiday exclusions", () => {
    const holidays = name.endsWith(".INTL") ? "1,{45667}" : "{45667}";
    expect(calculate(`=${name}(DATE(2025,1,9),DATE(2025,1,12),${holidays})`))
      .toEqual({ kind: "number", value: 1 });
  });
});
