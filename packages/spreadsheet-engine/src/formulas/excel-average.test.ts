import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
const position = { sheet: "s", row: 0, column: 1 };

function calculate(source: string, grammar = excelGrammar) {
  const parsed = parseExpression(source, { grammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const formula = serializeExpression(parsed.document, gnumericGrammar, false, true);
  const internal = parseExpression(formula, { position });
  if (!internal.ok) throw new Error(internal.diagnostic.message);
  expect(serializeExpression(internal.document, grammar, false, true)).toBe(serializeExpression(parsed.document, grammar, false, true));
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 9e307 } },
    { row: 1, column: 0, value: { kind: "number", value: 9e307 } },
    { ...position, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells.at(-1)!.value;
}

// Excel oracle: https://github.com/ironcalc/IronCalc/pull/1850
it.each(["AVERAGE(9E307,9E307)", "AVERAGE(A1:A2)", "AVERAGE({9E307,9E307})"])(
  "propagates Excel intermediate-sum overflow from %s", expression => {
    expect(calculate(`=${expression}`)).toEqual({ kind: "error", value: "#NUM!" });
    expect(calculate(`=ISERROR(${expression})`)).toEqual({ kind: "boolean", value: true });
    expect(calculate(`=IFERROR(${expression},"caught")`)).toEqual({ kind: "string", value: "caught" });
    expect(calculate(`=ERROR.TYPE(${expression})`)).toEqual({ kind: "number", value: 6 });
  }
);

it.each([
  ["=AVERAGE(9E306,9E306)", 9e306], ["=AVERAGE({1,3,5,8})", 4.25],
  ["=AVERAGE(9E307)", 9e307], ["=AVERAGE(9E307,-9E307)", 0],
  ['=AVERAGE(1,"3",TRUE)', 5 / 3], ['=AVERAGE({1,"text",TRUE})', 1]
] as const)("preserves finite Excel results for %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value });
});

it.each([
  ['=AVERAGE("invalid")', "#VALUE!"], ['=AVERAGE({"text",TRUE})', "#DIV/0!"],
  ["=AVERAGE(1/0,9E307,9E307)", "#DIV/0!"]
] as const)("preserves argument errors for %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "error", value });
});

it("preserves native stable means and other aggregates", () => {
  for (const formula of ["=AVERAGE(9E307,9E307)", "=AVERAGE(A1:A2)"]) {
    expect(calculate(formula, gnumericGrammar)).toEqual({ kind: "number", value: 9e307 });
  }
  expect(calculate("=_xlfngnumeric.AVERAGE(9E307,9E307)")).toEqual({ kind: "number", value: 9e307 });
  expect(calculate("=AVERAGEA(9E307,9E307)")).toEqual({ kind: "number", value: 9e307 });
});

// Reduced uncached fixture. Independent cached TRUE oracle: IronCalc
// cbb40012a4e3a69a989058ce0e24e17438668522, MATH_AND_TRIGONOMETRY/
// OVERFLOW_issue_1850.xlsx, Sheet1!B18 (Apache-2.0).
it("round-trips typed Excel AVERAGE overflow caches without changing formulas or inputs", async () => {
  const input = await readFile(new URL("./fixtures/excel-average-overflow.xlsx", import.meta.url));
  let book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(8);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const original = read(input, { sheetStubs: true }).Sheets[book.sheets[0]!.name]!;
  const expected = [
    { t: "e", v: 36 }, { t: "b", v: true }, { t: "s", v: "caught" },
    { t: "n", v: 6 }, { t: "e", v: 36 }, { t: "b", v: true },
    { t: "n", v: 4.25 }, { t: "n", v: 9e306 }
  ];
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output).Sheets[book.sheets[0]!.name]!;
    for (const [address, cell] of Object.entries(original)) {
      if (address.startsWith("!")) continue;
      if (cell.f) {
        const parsed = parseExpression(`=${cell.f}`, { grammar: excelGrammar, position });
        if (!parsed.ok) throw new Error(parsed.diagnostic.message);
        // XLSX serialization canonicalizes numeric literal spelling (9E307 -> 9e+307).
        expect(saved[address]!.f).toBe(serializeExpression(parsed.document, excelGrammar, false, true).slice(1));
      }
      else expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    for (const [index, value] of expected.entries()) {
      expect(saved[`C${index + 1}`]).toMatchObject(value);
    }
    book = await readXlsx(output, context);
    for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) {
      expect(cell.cachedResult).toEqual(cell.value);
      expect(cell.formulaDirty).toBe(false);
    }
  }
});
