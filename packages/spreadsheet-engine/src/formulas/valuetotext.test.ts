import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ['12.56', '12.56'], ['"hello"', 'hello'], ['"hello",0', 'hello'],
  ['"hello",1', '"hello"'], ['"a"&CHAR(34)&"b",1', '"a""b"'], ['"",1', '""'],
  ['TRUE', 'TRUE'], ['FALSE,1', 'FALSE'], ['12.56,1', '12.56'],
  ['1/0', '#DIV/0!'], ['1/0,1', '#DIV/0!'], ['NA(),1', '#N/A'],
  ['"#N/A",1', '"#N/A"'], ['Z99', ''], ['Z99,1', ''],
  ['1/3', '0.333333333333333'], ['0.000000007123456', '0.000000007123456'],
  ['4200', '4200'], ['0', '0'], ['-12.56', '-12.56'],
  ['1E20', '1E+20'], ['1E-20', '1E-20'],
  ['"x",TRUE', '"x"'], ['"x","1"', '"x"'], ['"x",', 'x']
])("serializes VALUETOTEXT(%s) as text", (args, value) => {
  const formula = `=VALUETOTEXT(${args})`;
  const book = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" as const } }
  ] }] };
  const cell = recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!;
  expect(cell.value).toEqual({ kind: "string", value });
  expect(cell.cachedResult).toEqual(cell.value);
  expect(cell.formula).toBe(formula);
  expect(book.sheets[0]!.cells[0]!.value.kind).toBe("blank");
});

it.each([
  ['VALUETOTEXT(12,2)', '#VALUE!'], ['VALUETOTEXT(1/0,2)', '#VALUE!'],
  ['VALUETOTEXT(12,-1)', '#VALUE!'], ['VALUETOTEXT(12,"bad")', '#VALUE!'],
  ['VALUETOTEXT(12,NA())', '#N/A'], ['VALUETOTEXT(1/0,NA())', '#N/A'],
  ['VALUETOTEXT()', '#N/A'], ['VALUETOTEXT(1,0,0)', '#N/A'],
  ['VALUETOTEXT(REPT("a",32766),1)', '#VALUE!']
])("keeps invalid formats and arity as typed errors: %s", (source, value) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${source}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value });
});

it("keeps serialized errors distinct from errors and leaves numeric inputs unchanged", () => {
  const formulas = ['=1/0', '=VALUETOTEXT(A1)', '=ISERROR(B1)', '=ISTEXT(B1)',
    '=IFERROR(B1,"caught")', '=IFERROR(A1,"caught")', '=1/3', '=VALUETOTEXT(G1)',
    '=LEN(VALUETOTEXT(REPT("a",32765),1))'];
  const cells = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: formulas.map((formula, column) =>
    ({ row: 0, column, formula, value: { kind: "blank" as const } })) }] }, context, true).sheets[0]!.cells;
  expect(cells.map(cell => cell.value)).toEqual([
    { kind: "error", value: "#DIV/0!" }, { kind: "string", value: "#DIV/0!" },
    { kind: "boolean", value: false }, { kind: "boolean", value: true },
    { kind: "string", value: "#DIV/0!" }, { kind: "string", value: "caught" },
    { kind: "number", value: 1 / 3 }, { kind: "string", value: "0.333333333333333" },
    { kind: "number", value: 32767 }
  ]);
});
