import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([false, true])("scopes Calc line-feed compatibility to referenced literal cells (%s)", ignoreReferenceLineBreaks => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "string", value: "Hello\nWorld" } },
    { row: 0, column: 1, formula: "=A1", value: { kind: "blank" } },
    { row: 0, column: 2, formula: '=CONCATENATE(A1:A1)', value: { kind: "blank" } },
    { row: 0, column: 3, formula: '=CHAR(10)', value: { kind: "blank" } },
    { row: 0, column: 4, formula: '=D1', value: { kind: "blank" } }
  ] }] }, {
    own() {}, signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, { force: true, ignoreReferenceLineBreaks });
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "string", value: "Hello\nWorld" },
    { kind: "string", value: ignoreReferenceLineBreaks ? "HelloWorld" : "Hello\nWorld" },
    { kind: "string", value: ignoreReferenceLineBreaks ? "HelloWorld" : "Hello\nWorld" },
    { kind: "string", value: "\n" },
    { kind: "string", value: "\n" }
  ]);
});
