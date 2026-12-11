import { expect, it } from "vitest";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each<[string, CellValue]>([
  ["=IFS(A1,3)", { kind: "number", value: 3 }],
  ["=IFS(A2,3)", { kind: "error", value: "#N/A" }],
  ["=IFS(A3,3)", { kind: "error", value: "#N/A" }],
  ["=IFS(A3,3,TRUE,4)", { kind: "number", value: 4 }],
  ["=IFS(-2,3)", { kind: "number", value: 3 }],
  ["=IFS(0.5,3)", { kind: "number", value: 3 }],
  ["=IFS(0,3)", { kind: "error", value: "#N/A" }],
  ["=IFS(A4,3,TRUE,4)", { kind: "error", value: "#VALUE!" }],
  ['=IFS("1",3)', { kind: "error", value: "#VALUE!" }],
  ['=IFS("TRUE",3)', { kind: "error", value: "#VALUE!" }],
  ['=IFS("",3,TRUE,4)', { kind: "error", value: "#VALUE!" }],
  ["=IFS(TRUE,3,1/0,9)", { kind: "number", value: 3 }],
  ["=IFS(A1,3,A4,9)", { kind: "number", value: 3 }],
  ["=IFS(A2,1/0,A3,1/0,-2,3,TRUE,9)", { kind: "number", value: 3 }],
  ["=IFS(A2,3,1/0,9)", { kind: "error", value: "#DIV/0!" }],
  ["=IFS(A1,1/0,TRUE,9)", { kind: "error", value: "#DIV/0!" }],
  ["=IFS(A1,A3)", { kind: "number", value: 0 }]
])("uses Excel IFS condition coercion and lazy selection for %s", (formula, expected) => {
  const book: Workbook = { sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 1 } },
    { row: 1, column: 0, value: { kind: "number", value: 0 } },
    { row: 3, column: 0, value: { kind: "string", value: "1" } },
    { row: 0, column: 1, formula, value: { kind: "blank" }, formulaDirty: true }
  ] }] };
  expect(recalculateWorkbook(book, context).sheets[0]!.cells.at(-1)!.value).toEqual(expected);
});
