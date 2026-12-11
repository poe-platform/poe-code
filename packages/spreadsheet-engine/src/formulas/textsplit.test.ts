import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it("round trips live Excel TEXTSPLIT through internal formula syntax", () => {
  const formula = '=_xlfn.TEXTSPLIT("Hello","")';
  const position = { sheet: "Data", row: 0, column: 0 };
  const parsed = parseExpression(formula, { grammar: excelGrammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const internal = serializeExpression(parsed.document, gnumericGrammar, false);
  const reopened = parseExpression(internal, { position });
  if (!reopened.ok) throw new Error(reopened.diagnostic.message);
  expect(serializeExpression(reopened.document, excelGrammar, false)).toBe(formula);
});

// IronCalc cbb40012a4e3a69a989058ce0e24e17438668522 (Apache-2.0),
// TEXT/TEXTSPLIT.xlsx: B2 and B26/D26/F26/H26/J26/L26 cache #VALUE!.
it.each([
  'TEXTSPLIT("Hello","")', 'TEXTSPLIT("Hello",)',
  'TEXTSPLIT("Hello",A1)', 'TEXTSPLIT("Hello",,A1)',
  'TEXTSPLIT("Hello",,"")', 'TEXTSPLIT("Hello",,)',
  'TEXTSPLIT("Hello","","")', 'TEXTSPLIT("Hello",{"",""})',
  'TEXTSPLIT("Hello",,{"";""})', 'TEXTSPLIT("Hello",A1:A2)',
  'TEXTSPLIT("Hello","",,TRUE)', 'TEXTSPLIT("","")'
])("rejects missing nonempty delimiters in %s", formula => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 1, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#VALUE!" });
});

it.each([
  ['TEXTSPLIT("Hello",",")', "Hello"],
  ['TEXTSPLIT("Hello",,",")', "Hello"],
  ['TEXTSPLIT("Hello",{"",","})', "Hello"],
  ['INDEX(TEXTSPLIT("a;b",,";"),2,1)', "b"],
  ['INDEX(TEXTSPLIT("a;b","",";"),2,1)', "b"],
  ['INDEX(TEXTSPLIT("a,b;c",{",",";"}),1,3)', "c"],
  ['INDEX(TEXTSPLIT("a,b",{"",","}),1,2)', "b"],
  ['INDEX(TEXTSPLIT("a,b;c",,{",";";"}),3,1)', "c"],
  ['INDEX(TEXTSPLIT("a,b;c",",",";",FALSE,0,"pad"),2,2)', "pad"],
  ['INDEX(TEXTSPLIT("a,,b",",",,TRUE),1,2)', "b"],
  ['INDEX(TEXTSPLIT("a b"," "),1,2)', "b"],
  ['INDEX(TEXTSPLIT("a0b",0),1,2)', "b"]
])("preserves usable delimiter behavior for %s", (formula, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Data", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value });
});
