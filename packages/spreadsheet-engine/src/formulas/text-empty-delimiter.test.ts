import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it, vi } from "vitest";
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

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/TEXT/TEXTBEFORE_TEXTAFTER_issue_1728.xlsx, B2:B11.
const cases = [
  ['TEXTAFTER("a-b-c","")', "s", "a-b-c"],
  ['TEXTAFTER("a-b-c","",2)', "s", "a-b-c"],
  ['TEXTAFTER("a-b-c","",100)', "s", "a-b-c"],
  ['LEN(TEXTAFTER("a-b-c","",-1))', "n", 0],
  ['TEXTAFTER("a-b-c","",0)', "e", 15],
  ['LEN(TEXTAFTER("",""))', "n", 0],
  ['LEN(TEXTBEFORE("a-b-c",""))', "n", 0],
  ['TEXTBEFORE("a-b-c","",-1)', "s", "a-b-c"],
  ['TEXTBEFORE("a-b-c","",-100)', "s", "a-b-c"],
  ['TEXTBEFORE("a-b-c","",0)', "e", 15],
  ['TEXTAFTER("a-b-c","",-1)', "s", ""],
  ['TEXTAFTER("a-b-c","",-100)', "s", ""],
  ['TEXTBEFORE("a-b-c","")', "s", ""],
  ['TEXTBEFORE("a-b-c","",100)', "s", ""],
  ['TEXTAFTER("","")', "s", ""],
  ['TEXTBEFORE("","")', "s", ""],
  ['TEXTAFTER("","",-100)', "s", ""],
  ['TEXTBEFORE("","",-100)', "s", ""],
  ['TEXTAFTER("a-b-c","-",2)', "s", "c"],
  ['TEXTBEFORE("a-b-c","-",2)', "s", "a-b"],
  ['TEXTAFTER("a-b-c","-",100)', "e", 42],
  ['TEXTBEFORE("a-b-c","-",-100)', "e", 42],
  ['TEXTAFTER("a-b-c","",1,1,1,1/0)', "s", "a-b-c"],
  ['TEXTBEFORE("a-b-c","",-1,1,1,1/0)', "s", "a-b-c"],
  ['TEXTAFTER("a-b-c","",0,0,0,1/0)', "e", 15],
  ['TEXTBEFORE("a-b-c","",0.5)', "e", 15],
  ['TEXTAFTER("a-b-c","",1,"invalid")', "e", 15],
  ['TEXTBEFORE("a-b-c","",1,0,"invalid")', "e", 15],
  ['TEXTAFTER("a-b-c","",1,0,1/0)', "e", 7],
  ['TEXTBEFORE("a-b-c","",1/0)', "e", 7],
  ['TEXTAFTER("a-b-c",1/0)', "e", 7],
  ['TEXTBEFORE(1/0,"")', "e", 7],
  ['TEXTAFTER("a-b-c","","100","0","0")', "s", "a-b-c"],
  ['_xlfn.TEXTAFTER("a-b-c","")', "s", "a-b-c"],
  ['_xlfn.TEXTBEFORE("a-b-c","")', "s", ""],
  ['_xlfngnumeric.TEXTAFTER("a-b-c","")', "e", 42],
  ['_xlfngnumeric.TEXTBEFORE("a-b-c","")', "e", 42]
] as const;

it.each(cases)("calculates Excel %s", (formula, type, value) => {
  const parsed = parseExpression(`=${formula}`, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const internal = serializeExpression(parsed.document, gnumericGrammar, false);
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: internal, value: { kind: "blank" } }
  ] }] };
  const expected = type === "s" ? { kind: "string", value }
    : type === "n" ? { kind: "number", value }
    : { kind: "error", value: value === 7 ? "#DIV/0!" : value === 15 ? "#VALUE!" : "#N/A" };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual(expected);
});

it("recalculates XLSX with typed empty-string caches, live formulas and unchanged array dimensions", async () => {
  const sheet = utils.aoa_to_sheet([["a-b-c", ""], ["é😀", ""], [true, 7]]);
  for (const [row, [f]] of cases.entries()) sheet[`C${row + 1}`] = { t: "n", f };
  sheet.D1 = { t: "n", f: 'TEXTAFTER(A1,B1,100,0,0,RAND())' };
  sheet.D2 = { t: "n", f: 'TEXTBEFORE(A2,B2,-100,0,0,RAND())' };
  utils.sheet_set_array_formula(sheet, "F1:G2", '_xlfn.TEXTAFTER("a-b-c","",{1,-1;100,-100})');
  utils.sheet_set_array_formula(sheet, "I1:J2", '_xlfn.TEXTBEFORE({"a-b-c","é😀";"","tail"},"",-100)');
  sheet["!ref"] = `A1:J${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  let book = await readXlsx(input, context);
  for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) expect(cell.value).toEqual({ kind: "blank" });
  const next = vi.fn(() => 0.25), supplied = { ...context, random: { next } };
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const calculated = recalculateWorkbook(book, supplied, true);
    expect(book).toEqual(original);
    expect(calculated.sheets[0]!.formulaGroups).toEqual(book.sheets[0]!.formulaGroups);
    const output = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(output).Sheets.Checks!;
    for (const [row, [formula, t, v]] of cases.entries()) {
      expect(saved[`C${row + 1}`], formula).toMatchObject({ t, v, f: formula.startsWith("_xlfn.") ? formula.slice(6) : formula });
    }
    expect(saved.D1).toMatchObject({ t: "s", v: "a-b-c", f: sheet.D1.f });
    expect(saved.D2).toMatchObject({ t: "s", v: "é😀", f: sheet.D2.f });
    for (const [address, value, range] of [
      ["F1", "a-b-c", "F1:G2"], ["G1", "", "F1:G2"],
      ["F2", "a-b-c", "F1:G2"], ["G2", "", "F1:G2"],
      ["I1", "a-b-c", "I1:J2"], ["J1", "é😀", "I1:J2"],
      ["I2", "", "I1:J2"], ["J2", "tail", "I1:J2"]
    ] as const) expect(saved[address]).toMatchObject({ t: "s", v: value, F: range });
    expect(saved.F1!.f).toBe('TEXTAFTER("a-b-c","",{1,-1;100,-100})');
    expect(saved.I1!.f).toBe('TEXTBEFORE({"a-b-c","é😀";"","tail"},"",-100)');
    for (const address of ["A1", "A2", "A3", "B1", "B2", "B3"]) {
      const { t, v } = sheet[address]!;
      expect(saved[address]).toMatchObject({ t, v });
    }
    book = await readXlsx(output, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
    for (const cell of calculated.sheets[0]!.cells) {
      expect(book.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
        .toMatchObject({ value: cell.value, ...(cell.formula && !cell.formulaGroup ? { formula: cell.formula, cachedResult: cell.value, formulaDirty: false } : {}) });
    }
  }
  expect(next).not.toHaveBeenCalled();
});
