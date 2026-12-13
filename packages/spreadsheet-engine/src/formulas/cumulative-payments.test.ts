import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";
import type { Workbook } from "@poe-code/spreadsheet-ast";
const context: CapabilityContext = {
  signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 10, operations: 100, workbookWork: 100000 },
  clock: { now: () => 0 }, own() {}
};
function calculate(formula: string) {
  const book: Workbook = { dateSystem: "1900", sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula, value: { kind: "number", value: 0 }, formulaDirty: true }
  ] }] };
  return recalculateWorkbook(book, context).sheets[0]!.cells[0]!.value;
}

it.each([
  [29.9, -5557.470043410287, -618.008757727844],
  [30.34, -5568.806241932207, -591.136668916254],
  [29, -5532.548153782534, -677.0852841431729],
  [30, -5560.093430505371, -611.79010419333]
])("preserves a %s-period loan term in cumulative payments", (periods, interest, principal) => {
  expect(calculate(`=CUMIPMT(.1,${periods},8000,3,10,1)`)).toEqual({
    kind: "number", value: expect.closeTo(interest, 8)
  });
  expect(calculate(`=CUMPRINC(.1,${periods},8000,3,10,1)`)).toEqual({
    kind: "number", value: expect.closeTo(principal, 8)
  });
});

it.each(["CUMIPMT", "CUMPRINC"])("includes only integer payment periods within %s bounds", name => {
  for (const timing of [0, 1]) {
    const term = name === "CUMIPMT" ? "IPMT" : "PPMT";
    const payment = (period: number) => `${term}(.01,${period},12,120000,0,${timing})`;
    for (const [start, end, expected] of [
      [1.5, 3, `=${payment(2)}+${payment(3)}`],
      [1.5, 3.5, `=${payment(2)}+${payment(3)}`],
      [2, 3, `=${payment(2)}+${payment(3)}`],
      [2, 2, `=${payment(2)}`],
      [1.5, 1.9, "=0"]
    ] as const) {
      const value = calculate(expected);
      if (value.kind !== "number") throw new Error("Expected numeric payment");
      expect(calculate(`=${name}(.01,12,120000,${start},${end},${timing})`)).toEqual({
        kind: "number", value: expect.closeTo(value.value, 8)
      });
    }
    for (const [start, end] of [[.5, 3], [3, 2], [1, 13]]) {
      expect(calculate(`=${name}(.01,12,120000,${start},${end},${timing})`)).toEqual({ kind: "error", value: "#NUM!" });
    }
  }
});
