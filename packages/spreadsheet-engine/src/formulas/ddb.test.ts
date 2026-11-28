import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 100000 }
};

it.each([
  [80000, 8000, 2, 3, [72000, 0]],
  [100, 10, 4, 8, [90, 0, 0, 0]],
  [100, 0, 4, 8, [100, 0, 0, 0]],
  [100, 10, 4, 4, [90, 0, 0, 0]],
  [100, 20, 4, 2, [50, 25, 5, 0]],
  [100, 0, 4, 2, [50, 25, 12.5, 6.25]],
  [100, 100, 2, 3, [0, 0]],
  [100, 110, 2, 3, [0, 0]]
] as const)("bounds DDB(%s,%s,%s,period,%s) across its schedule", (cost, salvage, life, factor, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Asset", cells: expected.map((_, row) => ({
    row, column: 0, formula: `=DDB(${cost},${salvage},${life},${row + 1},${factor})`,
    formulaDirty: true, value: { kind: "blank" as const }
  })) }] }, context);
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(
    expected.map(value => ({ kind: "number", value: expect.closeTo(value, 10) }))
  );
});
