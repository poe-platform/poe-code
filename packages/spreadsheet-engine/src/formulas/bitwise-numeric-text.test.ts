import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ["BITAND", 72], ["BITOR", 507], ["BITXOR", 435]
] as const)("includes numeric text in %s operands", (name, expected) => {
  const cases = [
    [`=${name}("123",456)`, expected],
    [`=${name}(123,"456")`, expected],
    [`=${name}(A1,A2)`, expected],
    [`=${name}(A1:A4)`, expected],
    [`=${name}({"123",456})`, expected],
    [`=${name}("123.9",456)`, expected],
    [`=${name}("-1",456)`, "#VALUE!"],
    [`=${name}("4503599627370497",456)`, "#VALUE!"],
    [`=${name}("-1",NA())`, "#N/A"],
    [`=${name}("4294967296",4294967296)`, name === "BITXOR" ? 0 : 4294967296]
  ] as const;
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "123" } },
    { row: 1, column: 0, value: { kind: "number", value: 456 } },
    { row: 2, column: 0, value: { kind: "string", value: "ignored" } },
    ...cases.map(([formula], row) => ({ row, column: 1, formula, value: { kind: "blank" as const } }))
  ] }] }, {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true);
  for (const [row, [formula, value]] of cases.entries()) {
    expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)?.value, formula)
      .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
  }
});
