import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/EDATE_issue_1399.xlsx rows 4:5 and EOMONTH_issue_1409.xlsx rows 4/7.
it.each([
  ["EDATE(,5)", "#N/A", 152],
  ["EDATE(45292,)", "#N/A", 45292], ["EOMONTH(45292,)", "#N/A", 45322],
  ["EDATE(45292)", "#N/A", "#N/A"], ["EOMONTH(45292)", "#N/A", 45322],
  ["EDATE(A3,5)", 152, 152],
  ["EDATE(45292,A3)", 45292, 45292], ["EOMONTH(45292,A3)", 45322, 45322],
  ["EDATE(45292,0)", 45292, 45292], ["EOMONTH(45292,0)", 45322, 45322],
  ['EDATE("",5)', "#VALUE!", "#VALUE!"], ['EOMONTH("",9)', "#VALUE!", "#VALUE!"],
  ["EDATE(TRUE,5)", "#VALUE!", "#VALUE!"], ["EOMONTH(45292,FALSE)", "#VALUE!", "#VALUE!"],
  ["EDATE(1/0,5)", "#DIV/0!", "#DIV/0!"], ["EOMONTH(45292,1/0)", "#DIV/0!", "#DIV/0!"]
] as const)("distinguishes Excel and native omitted arguments in %s", (source, excel, native) => {
  for (const [grammar, expected] of [[excelGrammar, excel], [gnumericGrammar, native]] as const) {
    const parsed = parseExpression(`=${source}`, { grammar, position: { sheet: "s", row: 0, column: 0 } });
    if (!parsed.ok) throw new Error("Invalid test formula");
    const formula = serializeExpression(parsed.document, gnumericGrammar, false);
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } }
    ] }] }, context, true).sheets[0]!.cells[0]!.value;
    expect(result).toEqual(typeof expected === "number"
      ? { kind: "number", value: expected } : { kind: "error", value: expected });
  }
});

it.each(["2006", "2008"] as const)("preserves XLSX formulas, input types, date systems, and typed caches (%s)", async version => {
  for (const dateSystem of ["1900", "1904"] as const) {
    const cases = [
      ["EDATE(,5)", "e", 42], ["EDATE(,)", "e", 42],
      ["EOMONTH(,9)", "e", 42], ["EOMONTH(,0)", "e", 42],
      ["EDATE(A3,5)", "n", 152],
      ["EDATE(A1,A3)", "n", 45292], ["EOMONTH(A1,A3)", "n", dateSystem === "1900" ? 45322 : 45321],
      ["EDATE(A2,5)", "e", 15], ["EOMONTH(A4,9)", "e", 15],
      ["EOMONTH(A1,0)", "n", dateSystem === "1900" ? 45322 : 45321],
      ["_xlfngnumeric.EDATE(,5)", "n", 152],
      ["_xlfngnumeric.EOMONTH(45292)", "n", dateSystem === "1900" ? 45322 : 45321]
    ] as const;
    const sheet = utils.aoa_to_sheet([[45292], [true], [], [""]]);
    cases.forEach(([f], row) => { sheet[`B${row + 1}`] = { t: "n", f }; });
    sheet["!ref"] = `A1:B${cases.length}`;
    const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
    source.Workbook = { WBProps: { date1904: dateSystem === "1904" } };
    let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual(cases.map(() => ({ kind: "blank" })));
    for (let pass = 0; pass < 2; pass++) {
      const original = structuredClone(book);
      const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
      expect(book).toEqual(original);
      const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
      book = await readXlsx(bytes, context);
      expect(book.dateSystem).toBe(dateSystem);
      cases.forEach(([f, t, v], row) => {
        expect(saved[`B${row + 1}`], f).toMatchObject({ f, t, v });
        const cell = book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)!;
        expect(cell.formula).toBeTruthy();
        expect(cell.formulaDirty).toBe(false);
        expect(cell.cachedResult).toEqual(cell.value);
        expect(cell.value.kind).toBe(t === "e" ? "error" : "number");
      });
      for (const address of ["A1", "A2", "A4"]) {
        expect(saved[address]).toMatchObject({ t: sheet[address]!.t, v: sheet[address]!.v });
      }
      expect(saved.A3).toBeUndefined();
    }
  }
});
