import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 10000 } };
function calculate(formula: string, supplied = context) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, supplied, true).sheets[0]!.cells[0]!.value;
}

// Microsoft's REGEXEXTRACT contract: modes 0/1/2, case flags 0/1, text results.
it.each([
  ['REGEXEXTRACT("LonelyPlanet","[A-Z][a-z]+")', "Lonely"],
  ['REGEXEXTRACT("LonelyPlanet","[A-Z][a-z]+",0)', "Lonely"],
  ['REGEXEXTRACT("abc123","([a-z]+)([0-9]+)")', "abc123"],
  ['REGEXEXTRACT("éclair😀", ".+")', "éclair😀"],
  ['REGEXEXTRACT("ÉCLAIR", "éclair",0,1)', "ÉCLAIR"],
  ['INDEX(REGEXEXTRACT("a😀é", ".",1),1,2)', "😀"],
  ['INDEX(REGEXEXTRACT("a😀é", "(a)(😀)(é)",2),1,3)', "é"],
  ['REGEXEXTRACT(12345,"[0-9]+")', "12345"],
  ['REGEXEXTRACT("ABC","abc",,1)', "ABC"],
  ['REGEXEXTRACT("ABC","abc",0,TRUE)', "ABC"],
  ['REGEXEXTRACT("ABC","abc","0","1")', "ABC"],
  ['REGEXEXTRACT("abc","(?<=a)b(?=c)")', "b"],
  ['REGEXEXTRACT("abc","")', ""],
  ['INDEX(REGEXEXTRACT("LonelyPlanet","[A-Z][a-z]+",1),1,2)', "Planet"],
  ['INDEX(REGEXEXTRACT("a1b2","([a-z])([0-9])",2),1,2)', "1"],
  ['INDEX(REGEXEXTRACT("ab","((a)(b))",2),1,3)', "b"],
  ['INDEX(REGEXEXTRACT("a","(a)(b)?",2),1,2)', ""],
  ['INDEX(REGEXEXTRACT("b","(a)|(b)",2),1,1)', ""],
  ['INDEX(REGEXEXTRACT("ab","",1),1,3)', ""],
  ['INDEX(REGEXEXTRACT("ab","(?=.)|.",1),1,4)', "b"],
])("extracts text for %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "string", value });
});

it.each([
  ['COLUMNS(REGEXEXTRACT("LonelyPlanet","[A-Z][a-z]+",1))', 2],
  ['ROWS(REGEXEXTRACT("LonelyPlanet","[A-Z][a-z]+",1))', 1],
  ['COLUMNS(REGEXEXTRACT("a","(a)(b)?",2))', 2],
  ['COLUMNS(REGEXEXTRACT("a1b2","([a-z])([0-9])",2))', 2],
  ['COLUMNS(REGEXEXTRACT("ab","",1))', 3],
])("preserves array dimensions in %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value });
});

it.each([
  ['REGEXEXTRACT("abc","z")', "#N/A"],
  ['REGEXEXTRACT("abc","z",1)', "#N/A"],
  ['REGEXEXTRACT("abc","(z)",2)', "#N/A"],
  ['REGEXEXTRACT("ABC","abc")', "#N/A"],
  ['REGEXEXTRACT("ABC","abc",0,0)', "#N/A"],
  ['REGEXEXTRACT("abc","[")', "#VALUE!"],
  ['REGEXEXTRACT("abc","(")', "#VALUE!"],
  ['REGEXEXTRACT("abc",")")', "#VALUE!"],
  ['REGEXEXTRACT("abc","[z-a]")', "#VALUE!"],
  ['REGEXEXTRACT("abc","a{3,2}")', "#VALUE!"],
  ['REGEXEXTRACT("abc","*a")', "#VALUE!"],
  ['REGEXEXTRACT("abc",CHAR(92))', "#VALUE!"],
  ['REGEXEXTRACT("abc","a",3)', "#VALUE!"],
  ['REGEXEXTRACT("abc","a",-1)', "#VALUE!"],
  ['REGEXEXTRACT("abc","a",0,2)', "#VALUE!"],
  ['REGEXEXTRACT("abc","a",0,-1)', "#VALUE!"],
  ['REGEXEXTRACT("abc","a","bad")', "#VALUE!"],
  ['REGEXEXTRACT(1/0,"a")', "#DIV/0!"],
  ['REGEXEXTRACT("abc",1/0)', "#DIV/0!"],
  ['REGEXEXTRACT("abc","a",1/0)', "#DIV/0!"],
  ['REGEXEXTRACT("abc","a",0,1/0)', "#DIV/0!"],
  ['REGEXEXTRACT("abc")', "#N/A"],
  ['REGEXEXTRACT("abc","a",0,0,0)', "#N/A"],
])("returns typed errors for %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "error", value });
});

it("bounds backtracking, array allocation and aggregate extracted text", () => {
  expect(() => calculate('REGEXEXTRACT("aaaaaaaaaaaaaaaaaaaa","(a|aa)*b")',
    { ...context, limits: { ...context.limits, workbookWork: 200 } })).toThrow("work limit");
  expect(() => calculate('COLUMNS(REGEXEXTRACT("abc","",1))',
    { ...context, limits: { ...context.limits, cells: 3 } })).toThrow("array limit");
  expect(() => calculate('REGEXEXTRACT("😀","(.)",2)',
    { ...context, limits: { ...context.limits, outputBytes: 3 } })).toThrow("text limit");
  expect(() => calculate('REGEXEXTRACT("abc","((abc))",2)',
    { ...context, limits: { ...context.limits, outputBytes: 5 } })).toThrow("text limit");
});

it("preserves cancellation during matching", () => {
  const signal = new AbortController().signal;
  const reason = new Error("cancel regex extraction");
  let checks = 0;
  signal.throwIfAborted = () => { if (++checks === 100) throw reason; };
  expect(() => calculate('REGEXEXTRACT("aaaaaaaaaaaaaaaaaaaa","(a|aa)*b")', { ...context, signal })).toThrow(reason);
});

it("does not misreport unsupported matching features as Excel pattern errors", () => {
  expect(() => calculate('REGEXEXTRACT("a","\\p{L}")')).toThrow("Unsupported ssconvert feature");
});
