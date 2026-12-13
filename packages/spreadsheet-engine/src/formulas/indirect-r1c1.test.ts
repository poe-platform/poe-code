import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";
import { setCellText } from "../workbook/updates/index.js";
import { parseExpression } from "./parser.js";
import { sylkGrammar } from "./conventions.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 1000, sheets: 10, operations: 10000 } };

it.each([
  ["R0C1", "#REF!"], ["R1C0", "#REF!"], ["R0C0", "#REF!"],
  ["R1C1:R2", "#REF!"], ["R1:R2C2", "#REF!"], ["C1:R2C2", "#REF!"],
  ["R1C1:C2", "#REF!"], ["R[bad]C1", "#REF!"],
  ["R1C1", 11], ["R2C2", 22], ["R[-2]C[-4]", 11], ["R1C1:R2C2", 33],
  ["R1:R2", 33], ["C1:C2", 33], ["R1C", 0], ["RC1", 0]
] as const)("validates INDIRECT R1C1 address %s", (reference, value) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 11 } },
    { row: 1, column: 1, value: { kind: "number", value: 22 } },
    { row: 2, column: 4, formula: `=SUM(INDIRECT("${reference}",FALSE))`, value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[2]!.value)
    .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});

it("recalculates when an INDIRECT selector becomes invalid and valid again", () => {
  let book: Workbook = { sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 11 } },
    { row: 0, column: 1, value: { kind: "string", value: "R1C1" } },
    { row: 0, column: 2, formula: '=INDIRECT(B1,FALSE)', value: { kind: "blank" } }
  ] }] };
  for (const [selector, value] of [["R1C1", 11], ["R0C1", "#REF!"], ["R1C1:R2", "#REF!"], ["R1C1", 11]] as const) {
    book = setCellText(book, { sheet: "s", startRow: 0, endRow: 0, startColumn: 1, endColumn: 1 }, selector, context);
    book = recalculateWorkbook(book, context);
    expect(book.sheets[0]!.cells[2]!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
  }
  book = setCellText(book, { sheet: "s", startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }, "44", context);
  expect(recalculateWorkbook(book, context).sheets[0]!.cells[2]!.value).toEqual({ kind: "number", value: 44 });
});

it.each(["R0C1", "R1C1:R2", "RC", "R[-1]C[1]"])("preserves SYLK parsing of %s", source => {
  expect(parseExpression(source, { grammar: sylkGrammar, position: { sheet: "s", row: 2, column: 4 } }).ok).toBe(true);
});
