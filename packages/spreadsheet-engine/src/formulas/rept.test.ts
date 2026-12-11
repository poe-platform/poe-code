import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ['REPT("x",32768)', "error", "#VALUE!"],
  ['REPT("ab",16384)', "error", "#VALUE!"],
  ['IFERROR(REPT("x",32768),"too long")', "string", "too long"],
  ['LEN(REPT("x",32767))', "number", 32767],
  ['LEN(REPT("ab",16383))', "number", 32766],
  ['LEN(REPT("x",32767.9))', "number", 32767],
  ['LEN(REPT("é",20000))', "number", 20000],
  ['LEN(REPT("😀",32767))', "number", 32767],
  ['REPT("😀",32768)', "error", "#VALUE!"],
  ['REPT("",123456789)', "string", ""],
  ['REPT("x",0)', "string", ""],
  ['REPT("ab",2.9)', "string", "abab"],
  ['REPT("x",0.9)', "string", ""],
  ['REPT("x",-0.5)', "error", "#VALUE!"],
  ['REPT("",-1)', "error", "#VALUE!"],
  ['REPT(1/0,0)', "error", "#DIV/0!"],
  ['REPT("",1/0)', "error", "#DIV/0!"],
  ['REPT("x",NA())', "error", "#N/A"]
] as const)("calculates %s within the Excel character limit", (formula, kind, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
});

// IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/TEXT/REPT.xlsx, Sheet1!C16: REPT("Hwllo",123456789).
// A small byte budget makes the unfixed path fail safely before allocating.
it("rejects an Excel-invalid result before byte-budget admission or result copying", () => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: '=REPT("Hwllo",123456789)', value: { kind: "blank" } }
  ] }] }, { ...context, limits: { ...context.limits, outputBytes: 1000, workbookWork: 1000 } }, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#VALUE!" });
});
