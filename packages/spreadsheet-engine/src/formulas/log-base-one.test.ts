import { expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each<[string, CellValue]>([
  ["=LOG(5,1)", { kind: "error", value: "#DIV/0!" }],
  ["=LOG(1,1)", { kind: "error", value: "#DIV/0!" }],
  ["=LOG(100,TRUE)", { kind: "error", value: "#DIV/0!" }],
  ["=LOG(100,A5)", { kind: "error", value: "#DIV/0!" }],
  ['=LOG("5","1")', { kind: "error", value: "#DIV/0!" }],
  ["=LOG(100,0)", { kind: "error", value: "#NUM!" }],
  ["=LOG(100,-1)", { kind: "error", value: "#NUM!" }],
  ["=LOG(0,10)", { kind: "error", value: "#NUM!" }],
  ["=LOG(0,1)", { kind: "error", value: "#NUM!" }],
  ["=LOG(-5,1)", { kind: "error", value: "#NUM!" }],
  ['=LOG("invalid",1)', { kind: "error", value: "#VALUE!" }],
  ["=LOG(#N/A,1)", { kind: "error", value: "#N/A" }],
  ["=LOG(8,2)", { kind: "number", value: 3 }],
  ["=LOG(100,10)", { kind: "number", value: 2 }],
  ["=LOG(100)", { kind: "number", value: 2 }],
  ["=ERROR.TYPE(LOG(5,1))", { kind: "number", value: 2 }],
  ["=ERROR.TYPE(LOG(0,1))", { kind: "number", value: 6 }],
  ["=IFERROR(LOG(100,A5),42)", { kind: "number", value: 42 }]
])("classifies LOG domains after argument coercion: %s", (formula, expected) => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 1, formula, value: { kind: "blank" } },
    { row: 4, column: 0, value: { kind: "boolean", value: true } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(expected);
});
