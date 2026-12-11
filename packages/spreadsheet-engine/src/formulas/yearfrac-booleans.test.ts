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

// Excel oracle: https://github.com/ironcalc/IronCalc/issues/610 and
// cbb40012a4e3a69a989058ce0e24e17438668522, DATE_AND_TIME/YEARFRAC_DATEDIF_issue_610.xlsx.
it.each([false, true])("preserves YEARFRAC Boolean errors through XLSX recalculation (date1904=%s)", async date1904 => {
  const cases = [
    ["YEARFRAC(FALSE,TRUE)", "#VALUE!"],
    ["YEARFRAC(A2,A1)", "#VALUE!"],
    ["YEARFRAC(A1,2)", "#VALUE!"],
    ["YEARFRAC(1,A1)", "#VALUE!"],
    ["YEARFRAC(FALSE,2)", "#VALUE!"],
    ["YEARFRAC(1,FALSE)", "#VALUE!"],
    ["YEARFRAC(TRUE,2)", "#VALUE!"],
    ["YEARFRAC(1,TRUE)", "#VALUE!"],
    ["YEARFRAC(45292,45657,TRUE)", "#VALUE!"],
    ["YEARFRAC(45292,45657,FALSE)", "#VALUE!"],
    ["YEARFRAC(45292,45657,A1)", "#VALUE!"],
    ["YEARFRAC(45292,45657,A2)", "#VALUE!"],
    ["YEARFRAC(45292,45657,1=1)", "#VALUE!"],
    ["YEARFRAC(IF(TRUE,FALSE,1),2)", "#VALUE!"],
    ["YEARFRAC(45292,45657,1)", 365 / 366],
    ["YEARFRAC(45292,45657,0)", 1],
    ["YEARFRAC(45292,45657)", 1],
    ["YEARFRAC(45292,45657,)", 1],
    ["YEARFRAC(45292,45657,2)", 365 / 360],
    ["YEARFRAC(45292,45657,3)", 1],
    ["YEARFRAC(45292,45657,4)", 359 / 360],
    ['YEARFRAC(45292,45657,"1")', 365 / 366],
    ["YEARFRAC(45292,45657,5)", "#NUM!"],
    ["YEARFRAC(1/0,2)", "#DIV/0!"],
    ["YEARFRAC(1,NA())", "#N/A"],
    ["YEARFRAC(1,2,NA())", "#N/A"],
    ['DATEDIF(FALSE,TRUE,"d")', 1],
    ['DATEDIF(A2,A1,"d")', 1]
  ] as const;
  const sheet = utils.aoa_to_sheet([[true], [false]]);
  for (const [index, [formula]] of cases.entries()) {
    const datedFormula = date1904 ? formula.replaceAll("45292", "43830").replaceAll("45657", "44195") : formula;
    sheet[`B${index + 1}`] = { t: "n", f: datedFormula };
    sheet[`C${index + 1}`] = { t: "n", f: `IFERROR(ERROR.TYPE(B${index + 1}),0)` };
  }
  sheet["!ref"] = `A1:C${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  source.Workbook = { WBProps: { date1904 } };
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const original = read(input, { sheetStubs: true }).Sheets.Checks!;
  let book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length * 2);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    expect(book.dateSystem).toBe(date1904 ? "1904" : "1900");
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output);
    expect(Boolean(saved.Workbook?.WBProps?.date1904)).toBe(date1904);
    book = await readXlsx(output, context);
    for (const [address, cell] of Object.entries(original)) {
      if (address.startsWith("!")) continue;
      if (cell.f) expect(saved.Sheets.Checks![address]!.f).toBe(cell.f);
      else expect(saved.Sheets.Checks![address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    for (const [index, [formula, expected]] of cases.entries()) {
      const value = typeof expected === "number" ? { kind: "number", value: expect.closeTo(expected, 12) }
        : { kind: "error", value: expected };
      expect(saved.Sheets.Checks![`B${index + 1}`], formula).toMatchObject(typeof expected === "number"
        ? { t: "n", v: expect.closeTo(expected, 12) }
        : { t: "e", v: { "#VALUE!": 15, "#NUM!": 36, "#DIV/0!": 7, "#N/A": 42 }[expected] });
      expect(book.sheets[0]!.cells.find(cell => cell.row === index && cell.column === 1), formula)
        .toMatchObject({ value, cachedResult: value, formulaDirty: false });
      const errorType = typeof expected === "number" ? 0 : { "#VALUE!": 3, "#NUM!": 6, "#DIV/0!": 2, "#N/A": 7 }[expected];
      expect(saved.Sheets.Checks![`C${index + 1}`], formula).toMatchObject({ t: "n", v: errorType });
    }
  }
});

it.each([gnumericGrammar, odfGrammar, excelGrammar])("preserves native YEARFRAC Boolean coercion through $id", grammar => {
  const position = { sheet: "s", row: 0, column: 0 };
  const source = grammar === excelGrammar ? "=_xlfngnumeric.YEARFRAC(45292,45657,TRUE)"
    : grammar === odfGrammar ? "=YEARFRAC(45292;45657;TRUE)" : "=YEARFRAC(45292,45657,TRUE)";
  const parsed = parseExpression(source, { grammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  expect(recalculateWorkbook({ sheets: [{ id: "s", name: "Native", cells: [
    { ...position, formula, value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 365 / 366 });
  const exported = serializeExpression(parsed.document, excelGrammar, false);
  expect(exported).toBe("=_xlfngnumeric.YEARFRAC(45292,45657,TRUE)");
  const reparsed = parseExpression(exported, { grammar: excelGrammar, position });
  if (!reparsed.ok) throw new Error(reparsed.diagnostic.message);
  expect(serializeExpression(reparsed.document, gnumericGrammar, false)).toBe(formula);
});
