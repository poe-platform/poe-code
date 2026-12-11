import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";
import type { CapabilityContext } from "../contracts.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 100, workbookWork: 10000 }
};

function calculate(formula: string, supplied = context) {
  const parsed = parseExpression(formula, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  formula = serializeExpression(parsed.document, gnumericGrammar, false);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } },
    { row: 0, column: 1, value: { kind: "number", value: 123 } },
    { row: 1, column: 1, value: { kind: "boolean", value: true } },
    { row: 2, column: 1, value: { kind: "string", value: "123" } }
  ] }] }, supplied, true).sheets[0]!.cells[0]!.value;
}

// Basic matches, case defaults and invalid-pattern results are independently
// covered by IronCalc cbb40012/base/src/test/text_functions/fn_regex.rs.
it.each([
  ['=REGEXTEST("Mr. Sherlock Holmes","[A-Z]")', true],
  ['=_xlfn.REGEXTEST("Mr. Sherlock Holmes","[A-Z]her")', true],
  ['=REGEXTEST("Mr. Sherlock Holmes","[0-9]+")', false],
  ['=REGEXTEST("Hello","hello")', false],
  ['=REGEXTEST("Hello","hello",0)', false],
  ['=REGEXTEST("Hello","hello",1)', true],
  ['=REGEXTEST("","^$")', true],
  ['=REGEXTEST(123,"^123$")', true],
  ['=REGEXTEST(TRUE,"TRUE")', true],
  ['=REGEXTEST("é😀","^..$")', true],
  ['=REGEXTEST("😀😀","^(😀)\\1$")', true],
  ['=REGEXTEST("😀x","(?<=😀)x")', true],
  ['=REGEXTEST("É","é",1)', true],
  ['=REGEXTEST("ς","σ",1)', true],
  ['=REGEXTEST("ſ","s",1)', true],
  ['=REGEXTEST("İ","i",1)', false],
  ['=REGEXTEST("ı","i",1)', false],
  ['=REGEXTEST("É","[à-ÿ]",1)', true],
  ['=REGEXTEST("K","[A-Z]",1)', true],
  ['=REGEXTEST("σ","[ς-ς]",1)', true],
  ['=REGEXTEST("ı","[I-I]",1)', false],
  ['=REGEXTEST("😀","[😀-🙏]")', true],
  ['=REGEXTEST("😀","^.$")', true],
  ['=REGEXTEST("😀","^..$")', false]
])("returns a logical match: %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "boolean", value });
});

it.each([
  ['=REGEXTEST("text","[")', "#VALUE!"],
  ['=REGEXTEST("text","(")', "#VALUE!"],
  ['=REGEXTEST("text","[z-a]")', "#VALUE!"],
  ['=REGEXTEST("text","*")', "#VALUE!"],
  ['=REGEXTEST("text",")")', "#VALUE!"],
  ['=REGEXTEST("text","a{3,2}")', "#VALUE!"],
  ['=REGEXTEST(1/0,"a")', "#DIV/0!"],
  ['=REGEXTEST("a",1/0)', "#DIV/0!"],
  ['=REGEXTEST("a","a",1/0)', "#DIV/0!"],
  ['=REGEXTEST("a","a","invalid")', "#VALUE!"]
])("preserves spreadsheet errors: %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "error", value });
});

it("bounds matching and compilation and preserves cancellation", () => {
  const formula = '=REGEXTEST("aaaaaaaaaaaaaaaaaaaa","(a|aa)*b")';
  expect(() => calculate(formula, { ...context, limits: { ...context.limits, workbookWork: 200 } })).toThrow("work limit");
  expect(() => calculate('=REGEXTEST("abc","(a(b))")', {
    ...context, limits: { ...context.limits, patternDepth: 1 }
  })).toThrow("pattern depth limit");
  const signal = new AbortController().signal, reason = new Error("cancel regex test");
  let checks = 0;
  signal.throwIfAborted = () => { if (++checks === 100) throw reason; };
  expect(() => calculate(formula, { ...context, signal })).toThrow(reason);
});

it("does not disguise unsupported PCRE features as a false result or invalid pattern", () => {
  expect(() => calculate('=REGEXTEST("é","\\p{L}")')).toThrow("Unsupported ssconvert feature");
});
