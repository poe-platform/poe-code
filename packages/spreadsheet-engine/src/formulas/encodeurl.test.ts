import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/TEXT/ENCODEURL.xlsx, ENCODEURL!B50 caches #VALUE!.
it.each([
  ['ENCODEURL(REPT(" ",10923))', "error", "#VALUE!"],
  ['LEN(ENCODEURL(REPT(" ",10923)))', "error", "#VALUE!"],
  ['IFERROR(ENCODEURL(REPT(" ",10923)),"too long")', "string", "too long"],
  ['LEN(ENCODEURL(REPT(" ",10922)))', "number", 32766],
  ['LEN(ENCODEURL(REPT("é",5461)))', "number", 32766],
  ['ENCODEURL(REPT("é",5462))', "error", "#VALUE!"],
  ['ENCODEURL("a b")', "string", "a%20b"],
  ['ENCODEURL("a b/é😀")', "string", "a%20b%2F%C3%A9%F0%9F%98%80"],
  ['ENCODEURL("AZaz09-._~")', "string", "AZaz09-._~"],
  ['ENCODEURL("")', "string", ""],
  ['ENCODEURL(1/0)', "error", "#DIV/0!"]
] as const)("calculates %s within the encoded-result character limit", (formula, kind, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
});
