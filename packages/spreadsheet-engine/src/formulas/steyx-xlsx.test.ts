import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar, odfGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel's fewer-than-three-pairs rule is independently cached at CORREL!B46 in:
// IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/CORREL_SLOPE_INTERCEPT_RSQ_STEYX_issue_1827.xlsx.
it("saves typed STEYX errors and ERROR.TYPE results while preserving live XLSX formulas", async () => {
  const cases = [
    ["STEYX(B1:B2,A1:A2)", "#DIV/0!"],
    ["STEYX({2,4},{1,2})", "#DIV/0!"],
    ["STEYX(B1,A1)", "#DIV/0!"],
    ["STEYX({3,5,7},{1,1,1})", "#DIV/0!"],
    ["STEYX(B1:B3,A1:A3)", 0],
    ["STEYX({3,5,7},{1,3})", "#N/A"],
    ["STEYX(B1:B5,A1:A5)", 0],
    ["STEYX(B2:B5,A2:A5)", "#DIV/0!"],
    ["STEYX({2,4,5},{1,2,3})", Math.sqrt(1 / 6)],
    ["STEYX({3,3,3},{1,2,3})", 0],
    ["STEYX({1,#VALUE!},{1,2})", "#VALUE!"],
    ["STEYX(A4:A5,B4:B5)", "#DIV/0!"],
    ["CORREL(B1:B2,A1:A2)", 1],
    ["PEARSON(B1:B2,A1:A2)", 1],
    ["RSQ(B1:B2,A1:A2)", 1],
    ["SLOPE(B1:B2,A1:A2)", 1],
    ["INTERCEPT(B1:B2,A1:A2)", 2],
    ["_xlfn.FORECAST.LINEAR(5,B1:B2,A1:A2)", 7],
    ["_xlfn.COVARIANCE.P(B1:B2,A1:A2)", 1],
    ["_xlfn.COVARIANCE.S(B1:B2,A1:A2)", 2]
  ] as const;
  const sheet = utils.aoa_to_sheet([[1, 3], [3, 5], [5, 7], [true, 9], [7, "11"]]);
  for (const [index, [formula]] of cases.entries()) {
    sheet[`C${index + 1}`] = { t: "n", f: formula };
    sheet[`D${index + 1}`] = { t: "n", f: `IFERROR(ERROR.TYPE(${formula}),0)` };
    sheet[`E${index + 1}`] = { t: "n", f: `IFERROR(ERROR.TYPE(C${index + 1}),0)` };
  }
  sheet["!ref"] = `A1:E${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const original = read(input, { sheetStubs: true }).Sheets.Checks!;
  let book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length * 3);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output).Sheets.Checks!;
    book = await readXlsx(output, context);
    for (const [address, cell] of Object.entries(original)) {
      if (address.startsWith("!")) continue;
      if (cell.f) expect(saved[address]!.f).toBe(cell.f);
      else expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    for (const [index, [formula, expected]] of cases.entries()) {
      const value = typeof expected === "number" ? { kind: "number", value: expect.closeTo(expected, 12) }
        : { kind: "error", value: expected };
      expect(saved[`C${index + 1}`], formula).toMatchObject(typeof expected === "number"
        ? { t: "n", v: expect.closeTo(expected, 12) }
        : { t: "e", v: { "#DIV/0!": 7, "#N/A": 42, "#VALUE!": 15 }[expected] });
      expect(book.sheets[0]!.cells.find(cell => cell.row === index && cell.column === 2), formula)
        .toMatchObject({ value, cachedResult: value, formulaDirty: false });
      const errorType = typeof expected === "number" ? 0 : { "#DIV/0!": 2, "#N/A": 7, "#VALUE!": 3 }[expected];
      for (const column of ["D", "E"]) expect(saved[`${column}${index + 1}`], formula).toMatchObject({ t: "n", v: errorType });
    }
  }
});

it.each([gnumericGrammar, odfGrammar, excelGrammar])("preserves native STEYX semantics through $id import and Excel export", grammar => {
  const source = grammar === excelGrammar ? "=_xlfngnumeric.STEYX({2,4},{1,2})"
    : grammar === odfGrammar ? "=STEYX({2;4};{1;2})" : "=STEYX({2,4},{1,2})";
  const position = { sheet: "s", row: 0, column: 0 };
  const parsed = parseExpression(source, { grammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  expect(recalculateWorkbook({ sheets: [{ id: "s", name: "Native", cells: [
    { row: 0, column: 0, formula, formulaDirty: true, value: { kind: "blank" } }
  ] }] }, context).sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#NUM!" });
  const exported = serializeExpression(parsed.document, excelGrammar, false);
  expect(exported).toBe("=_xlfngnumeric.STEYX({2,4},{1,2})");
  const reparsed = parseExpression(exported, { grammar: excelGrammar, position });
  if (!reparsed.ok) throw new Error(reparsed.diagnostic.message);
  expect(serializeExpression(reparsed.document, gnumericGrammar, false)).toBe(formula);
});
