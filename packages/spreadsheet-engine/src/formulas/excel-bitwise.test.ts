import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 1000, workbookWork: 100000 }
};

function importFormula(source: string) {
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 1 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  return serializeExpression(parsed.document, gnumericGrammar, false);
}

it.each([
  ["BITAND(12.5,3)", "#NUM!"],
  ["BITOR(3,0.1)", "#NUM!"],
  ["BITXOR(-34,2)", "#NUM!"],
  ["BITAND(2^48,3)", "#NUM!"],
  ["BITOR(3,2^48)", "#NUM!"],
  ["BITLSHIFT(12.5,0)", "#NUM!"],
  ["BITRSHIFT(2^48,0)", "#NUM!"],
  ["BITRSHIFT(12,54)", "#NUM!"],
  ["BITLSHIFT(12,-54)", "#NUM!"],
  ["BITLSHIFT(2^47,1)", "#NUM!"],
  ["BITRSHIFT(2^47,-1)", "#NUM!"],
  ["BITAND(2^48-1,1)", 1],
  ['BITAND("123",456)', 72],
  ['BITOR(123,"456")', 507],
  ['BITXOR("123",456)', 435],
  ["BITRSHIFT(12,53)", 0],
  ["BITLSHIFT(12,-1)", 6],
  ["BITLSHIFT(1,47)", 140737488355328],
  ["BITLSHIFT(0,53)", 0],
  ["BITRSHIFT(12,1.9)", 6],
  ["BITLSHIFT(12,-1.9)", 6],
  ["BITRSHIFT(12,53.9)", "#NUM!"],
  ['BITAND("invalid",3)', "#VALUE!"],
  ["BITAND(12,NA())", "#N/A"],
  ["BITAND(A1,3)", "#NUM!"]
] as const)("calculates Excel %s as %s", (expression, value) => {
  for (const prefix of ["", "_xlfn."]) {
    const formula = importFormula(`=${prefix}${expression}`);
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
      { row: 0, column: 0, value: { kind: "number", value: 12.5 } },
      { row: 0, column: 1, formula, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(book.sheets[0]!.cells[1]!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
  }
});

it("keeps invalid shipping masks visible to downstream IFERROR", () => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, formula: importFormula('=IFERROR(_xlfn.BITAND(12.5,3),"Invalid mask")'), value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value: "Invalid mask" });
});

it.each([
  ["BITAND(12.5,3)", 0], ["BITOR(3,0.1)", 3], ["BITXOR(-34,2)", "#VALUE!"],
  ["BITLSHIFT(12.5,0)", 12], ["BITRSHIFT(2^48,0)", 281474976710656]
] as const)("preserves explicitly Gnumeric %s", (expression, value) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, formula: importFormula(`=_xlfngnumeric.${expression}`), value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
});

it.each(["BITAND", "BITOR", "BITXOR", "BITLSHIFT", "BITRSHIFT"])("round trips Excel and Gnumeric %s identities", name => {
  for (const prefix of ["_xlfn.", "_xlfngnumeric."]) {
    const source = `=${prefix}${name}(12,3)`;
    const parsed = parseExpression(importFormula(source), { position: { sheet: "s", row: 0, column: 1 } });
    if (!parsed.ok) throw new Error("Invalid internal formula");
    expect(serializeExpression(parsed.document, excelGrammar, false)).toBe(source);
  }
});
