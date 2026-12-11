import { describe, expect, it } from "vitest";
import type { Cell } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

describe.each(["1900", "1904"] as const)("WEEKNUM input types with the %s date system", dateSystem => {
  function calculate(formula: string, cells: Cell[] = []) {
    return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "S", cells: [
      { row: 0, column: 2, formula, value: { kind: "blank" } }, ...cells
    ] }] }, context, true).sheets[0]!.cells[0]!.value;
  }

  it.each([undefined, 1, 2, 11, 12, 13, 14, 15, 16, 17, 21, 150])(
    "rejects stored and formula-produced boolean date cells with return type %s", method => {
      for (const value of [true, false]) {
        for (const formula of [undefined, value ? "=TRUE()" : "=FALSE()", value ? "=1=1" : "=1=0"]) {
          const cell: Cell = { row: 0, column: 0, ...(formula ? { formula } : {}),
            value: formula ? { kind: "blank" } : { kind: "boolean", value } };
          expect(calculate(`=WEEKNUM(A1${method === undefined ? "" : `,${method}`})`, [cell]))
            .toEqual({ kind: "error", value: "#VALUE!" });
        }
      }
    }
  );

  it.each([true, false])("preserves WEEKDAY coercion of %s", value => {
    const expected = calculate(`=WEEKDAY(${value ? 1 : 0})`);
    expect(expected.kind).toBe("number");
    for (const formula of [undefined, value ? "=TRUE()" : "=FALSE()", value ? "=1=1" : "=1=0"]) {
      expect(calculate("=WEEKDAY(A1)", [{ row: 0, column: 0, ...(formula ? { formula } : {}),
        value: formula ? { kind: "blank" } : { kind: "boolean", value } }]))
        .toEqual(expected);
    }
  });

  it.each([["", 1], [",1", 1], [",2", 1], [",21", 53], [",150", 53]] as const)(
    "preserves numeric date references with return type %s", (method, value) => {
      expect(calculate(`=WEEKNUM(A1${method})`, [
        { row: 0, column: 0, formula: "=DATE(2021,1,1)", value: { kind: "blank" } }
      ])).toEqual({ kind: "number", value });
    }
  );

  it.each([
    "=WEEKNUM(1/0)", "=WEEKNUM(1/0,21)", "=WEEKNUM(46023,1/0)",
    "=WEEKNUM(A1)", "=WEEKNUM(A1,21)", "=WEEKNUM(46023,A1)", "=WEEKNUM(TRUE,A1)"
  ])("propagates argument errors in %s", formula => {
    expect(calculate(formula, [
      { row: 0, column: 0, formula: "=1/0", value: { kind: "blank" } }
    ])).toEqual({ kind: "error", value: "#DIV/0!" });
  });

  it("preserves the numeric date control", () => {
    expect(calculate("=WEEKNUM(A1)", [
      { row: 0, column: 0, value: { kind: "number", value: 46023 } }
    ])).toEqual({ kind: "number", value: 1 });
  });
});
