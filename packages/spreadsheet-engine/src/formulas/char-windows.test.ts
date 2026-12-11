import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

it.each([
  [129, "\u0081"], [141, "\u008d"], [143, "\u008f"], [144, "\u0090"], [157, "\u009d"],
  [128, "€"], [65, "A"], [13, "\r"], [255, "ÿ"]
] as const)("preserves the Windows Excel character for CHAR(%i)", (code, text) => {
  const workbook: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, value: { kind: "number", value: code } },
    { row: 0, column: 1, formula: "=CHAR(A1)", value: { kind: "blank" } },
    { row: 0, column: 2, formula: "=UNICODE(B1)", value: { kind: "blank" } }
  ] }] };
  const original = structuredClone(workbook);
  const result = recalculateWorkbook(workbook, context, true);
  expect(result.sheets[0]!.cells).toEqual([
    original.sheets[0]!.cells[0],
    expect.objectContaining({ formula: "=CHAR(A1)", value: { kind: "string", value: text } }),
    expect.objectContaining({ formula: "=UNICODE(B1)", value: { kind: "number", value: text.codePointAt(0) } })
  ]);
  expect(workbook).toEqual(original);
});

it.each([0, -1, 256])("keeps CHAR(%i) outside the Windows byte range invalid", code => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, formula: `=CHAR(${code})`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#VALUE!" });
});
