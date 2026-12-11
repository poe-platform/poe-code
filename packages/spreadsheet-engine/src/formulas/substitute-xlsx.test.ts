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

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/TEXT/SUBSTITUTE_issue_1889.xlsx.
it("rejects Excel Boolean SUBSTITUTE selectors and saves live formulas with typed error caches", async () => {
  const cases = [
    ['SUBSTITUTE("a-b-c","-","+",TRUE)', "e", 15],
    ['SUBSTITUTE("a-b-c","-","+",FALSE)', "e", 15],
    ['SUBSTITUTE("a-b-c","-","+",A1)', "e", 15],
    ['SUBSTITUTE("a-b-c","-","+",A2)', "e", 15],
    ['SUBSTITUTE("a-b-c","","+",TRUE)', "e", 15],
    ['SUBSTITUTE("a-b-c","","+",FALSE)', "e", 15],
    ['SUBSTITUTE("a-b-c","","+",A1)', "e", 15],
    ['SUBSTITUTE("a-b-c","","+",A2)', "e", 15],
    ['SUBSTITUTE("a-b-c","-","+","TRUE")', "e", 15],
    ['SUBSTITUTE("a-b-c","-","+",A5)', "e", 15],
    ['SUBSTITUTE("a-b-c","","+","TRUE")', "e", 15],
    ['SUBSTITUTE("a-b-c","-","+",1)', "s", "a+b-c"],
    ['SUBSTITUTE("a-b-c","-","+","1")', "s", "a+b-c"],
    ['SUBSTITUTE("a-b-c","-","+",A3)', "s", "a+b-c"],
    ['SUBSTITUTE("a-b-c","-","+",A4)', "s", "a+b-c"],
    ['SUBSTITUTE("a-b-c","","+","1")', "s", "a-b-c"],
    ['SUBSTITUTE("a-b-c","-","+")', "s", "a+b+c"],
    ['SUBSTITUTE("a-b-c","-","+",1/0)', "e", 7],
    ['IFERROR(B1,"invalid selector")', "s", "invalid selector"],
    ['LEFT("abc",TRUE)', "s", "a"],
    ['MID("abc",TRUE,TRUE)', "s", "a"],
    ['REPLACE("abc",TRUE,TRUE,"x")', "s", "xbc"],
    ['FIND("a","abc",TRUE)', "n", 1],
    ['_xlfngnumeric.SUBSTITUTE("a-b-c","-","+",TRUE)', "s", "a+b-c"],
    ['_xlfngnumeric.SUBSTITUTE("a-b-c","","+",TRUE)', "s", "a-b-c"]
  ] as const;
  const sheet = utils.aoa_to_sheet([[true], [false], [1], ["1"], ["TRUE"]]);
  for (const [row, [formula]] of cases.entries()) sheet[`B${row + 1}`] = { t: "n", f: formula };
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  let book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes).Sheets.Checks!;
    for (const [row, [f, t, v]] of cases.entries()) expect(saved[`B${row + 1}`], f).toMatchObject({ f, t, v });
    for (const address of ["A1", "A2", "A3", "A4", "A5"]) {
      const { t, v } = sheet[address]!;
      expect(saved[address]).toMatchObject({ t, v });
    }
    book = await readXlsx(bytes, context);
    for (const [row, [, type, value]] of cases.entries()) {
      if (type !== "e") continue;
      const expected = { kind: "error", value: value === 7 ? "#DIV/0!" : "#VALUE!" };
      expect(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)).toMatchObject({
        value: expected, cachedResult: expected, formulaDirty: false
      });
    }
  }
});

it.each([gnumericGrammar, odfGrammar])("preserves native SUBSTITUTE Boolean coercion through Excel export ($id)", grammar => {
  const position = { sheet: "s", row: 0, column: 0 };
  const source = '=SUBSTITUTE("a-b-c","-","+",TRUE)';
  const parsed = parseExpression(`=SUBSTITUTE(${['"a-b-c"', '"-"', '"+"', "TRUE"].join(grammar.arguments)})`, { grammar, position });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const excel = serializeExpression(parsed.document, excelGrammar, false);
  expect(excel).toBe('=_xlfngnumeric.SUBSTITUTE("a-b-c","-","+",TRUE)');
  const imported = parseExpression(excel, { grammar: excelGrammar, position });
  if (!imported.ok) throw new Error(imported.diagnostic.message);
  const formula = serializeExpression(imported.document, gnumericGrammar, false);
  expect(formula).toBe(source);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value: "a+b-c" });
});
