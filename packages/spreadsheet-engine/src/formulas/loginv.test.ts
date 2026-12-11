import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
};

it.each([
  ["0,0,1", "#NUM!"],
  ["1,0,1", "#NUM!"],
  ["-0.1,0,1", "#NUM!"],
  ["1.1,0,1", "#NUM!"],
  ["0.5,0,0", "#NUM!"],
  ["0.5,0,-1", "#NUM!"],
  ["0.5,0,1", 1],
  ["0.5,-2,0.4", Math.exp(-2)],
  ["0.5,2,0.4", Math.exp(2)],
  ["0.15865525393145707,-1,2", Math.exp(-3)],
  ["0.8413447460685429,1,2", Math.exp(3)],
] as const)("LOGINV(%s) respects the Excel domain", (args, expected) => {
  const formula = `=LOGINV(${args})`;
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } },
    { row: 1, column: 0, formula: "=IFERROR(A1,99)", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]).toMatchObject({ formula, value: typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 12) }
    : { kind: "error", value: expected } });
  expect(book.sheets[0]!.cells[1]!.value).toEqual({
    kind: "number", value: typeof expected === "number" ? expect.closeTo(expected, 12) : 99
  });
});
