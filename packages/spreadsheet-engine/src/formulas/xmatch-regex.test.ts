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

it.each([
  ['=XMATCH("^[A-Z].*y$",{"Germany";"Italy";"France";"Francialy"},3,1)', 1],
  ['=_xlfn.XMATCH("^[A-Z].*y$",{"Germany";"Italy";"France";"Francialy"},3,-1)', 4],
  ['=XMATCH("Fran*",{"Germany";"Italy";"France";"Francialy"},2)', 3],
  ['=XMATCH("Germany",{"Germany";"Italy";"France";"Francialy"},0)', 1],
  ['=XMATCH("any",{"Germany","Italy","France","Francialy"},3)', 1],
  ['=XMATCH("^g",{"Germany","germany"},3)', 2],
  ['=XMATCH("(?i)^g",{"Germany","germany"},3)', 1],
  ['=XMATCH("^([A-Z])\\1$",{"AB","AA"},3)', 2],
  ['=XMATCH("Fran(?=cialy)",{"France","Francialy"},3)', 2],
  ['=XMATCH("^$",{1,TRUE,""},3)', 3],
  ['=XMATCH("^123$",B1:B3,3)', 3],
  ['=XMATCH("",{"Germany"},3)', 1],
  ['=XLOOKUP("y$",{"Germany";"Italy";"France";"Francialy"},{10;20;30;40},,3,-1)', 40],
  ['=XMATCH(25,{50;40;30;20;10},-1,-2)', 4],
  ['=XMATCH(25,{50;40;30;20;10},1,-2)', 3],
  ['=MATCH(25,{10;20;30},3)', 2]
])("matches regexes without changing other lookup modes: %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value });
});

it.each([
  '=XMATCH("^Spain$",{"Germany";"Italy"},3)',
  '=XMATCH("^123$",{123,TRUE},3)',
  '=XMATCH("^Germany$",{"Germany"},0)',
  '=XMATCH("^Germany$",{"Germany"},2)'
])("returns #N/A when there is no match: %s", formula => {
  expect(calculate(formula)).toEqual({ kind: "error", value: "#N/A" });
});

it("bounds regex compilation and matching work", () => {
  expect(() => calculate('=XMATCH("(a|aa)*b",{"aaaaaaaaaaaaaaaaaaaa"},3)', {
    ...context, limits: { ...context.limits, workbookWork: 200 }
  })).toThrow("work limit");
  expect(() => calculate('=XMATCH("(a(b))",{"abc"},3)', {
    ...context, limits: { ...context.limits, patternDepth: 1 }
  })).toThrow("pattern depth limit");
});

it.each([2, -2])("rejects regex matching with binary search mode %s", mode => {
  expect(calculate(`=XMATCH("Germany",{"Germany"},3,${mode})`)).toEqual({ kind: "error", value: "#VALUE!" });
});

// Excel regex lookup mode uses the same Unicode PCRE profile as REGEXTEST.
it.each([
  ['=XMATCH("é",{"abc","café"},3)', 2],
  ['=XMATCH("^.$",{"😀","é"},3)', 1],
  ['=XMATCH("^..$",{"😀","東京"},3)', 2],
  ['=XMATCH("^[😀-🙏]+$",{"abc","😀🙏"},3)', 2],
  ['=XMATCH("(?i)^é$",{"abc","É"},3)', 2],
  ['=XMATCH("é",{"é","café"},3,-1)', 2],
  ['=XLOOKUP("東京",{"Paris";"東京"},{10;20},,3)', 20],
])("matches Unicode patterns and candidates: %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value });
});

it("returns no match for a Unicode pattern absent from ASCII candidates", () => {
  expect(calculate('=XMATCH("é",{"abc"},3)')).toEqual({ kind: "error", value: "#N/A" });
});

it.each([
  '=XMATCH(REPT("😀",100),{"abc"},3)',
  '=XMATCH(".",REPT("😀",100),3)',
])("bounds Unicode regex input bytes: %s", formula => {
  expect(() => calculate(formula, { ...context, limits: { ...context.limits, inputBytes: 300 } })).toThrow("input byte limit");
});

it("rejects unsupported pattern syntax explicitly", () => {
  expect(() => calculate('=XMATCH("[",{"abc"},3)')).toThrow("pattern syntax");
});

it("preserves cancellation during regex matching", () => {
  const signal = new AbortController().signal, reason = new Error("cancel regex lookup");
  let checks = 0;
  signal.throwIfAborted = () => { if (++checks === 100) throw reason; };
  expect(() => calculate('=XMATCH("(a|aa)*b",{"aaaaaaaaaaaaaaaaaaaa"},3)', { ...context, signal })).toThrow(reason);
});
