import { read, utils, write } from "@e965/xlsx";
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

// Independent least-squares solutions for y = {2,4,7}, x = {1,2,3}.
const linear = [11 / 6, 13 / 3, 41 / 6];
const throughOrigin = [31 / 14, 31 / 7, 93 / 14];
const exponential = [1, 2, 3].map(x => Math.exp(Math.log(56) / 3 + (x - 2) * Math.log(3.5) / 2));
const cases: [string, string, number[][]][] = [
  ["TREND({2,4,7})", "A1:C1", [linear]],
  ["TREND({2,4,7},,,FALSE)", "A1:C1", [throughOrigin]],
  ["GROWTH({2,4,7})", "A1:C1", [exponential]],
  ["TREND({2;4;7})", "A1:A3", linear.map(value => [value])],
  ["GROWTH({2;4;7})", "A1:A3", exponential.map(value => [value])],
  ["TREND({2,4,7},{1,2,3})", "A1:C1", [linear]],
  ["GROWTH({2,4,7},{1,2,3})", "A1:C1", [exponential]],
  ["TREND({2,4,7},,{1,2,3})", "A1:C1", [linear]]
];

function calculate(formula: string, grammar = excelGrammar) {
  const parsed = parseExpression(formula, { grammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  return recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [{
    row: 0, column: 0, formula: serializeExpression(parsed.document, gnumericGrammar, true), value: { kind: "blank" }
  }] }] }, context, true).sheets[0]!.cells[0]!.value;
}

it.each(cases)("evaluates Excel default-axis dimensions and every value: %s", (formula, _range, values) => {
  expect(calculate(`ROWS(${formula})`)).toEqual({ kind: "number", value: values.length });
  expect(calculate(`COLUMNS(${formula})`)).toEqual({ kind: "number", value: values[0]!.length });
  for (const [row, cells] of values.entries()) for (const [column, value] of cells.entries()) {
    expect(calculate(`INDEX(${formula},${row + 1},${column + 1})`))
      .toEqual({ kind: "number", value: expect.closeTo(value, 10) });
  }
});

it.each(["TREND", "GROWTH"])("retains the native %s default column through Excel export", name => {
  const formula = `${name}({2,4,7})`;
  const parsed = parseExpression(formula, { grammar: gnumericGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  const exported = serializeExpression(parsed.document, excelGrammar, false).slice(1);
  expect(exported).toBe(`_xlfngnumeric.${formula}`);
  for (const [expression, grammar] of [[formula, gnumericGrammar], [exported, excelGrammar]] as const) {
    expect(calculate(`ROWS(${expression})`, grammar)).toEqual({ kind: "number", value: 3 });
    expect(calculate(`COLUMNS(${expression})`, grammar)).toEqual({ kind: "number", value: 1 });
    const values = name === "TREND" ? linear : exponential;
    for (const [row, value] of values.entries()) {
      expect(calculate(`INDEX(${expression},${row + 1},1)`, grammar))
        .toEqual({ kind: "number", value: expect.closeTo(value, 10) });
    }
  }
});

it.each(cases)("round trips uncached Excel default-axis arrays: %s", async (formula, range, values) => {
  const sheet = utils.aoa_to_sheet([[0]]);
  utils.sheet_set_array_formula(sheet, range, formula);
  sheet.E1 = { t: "n", v: -1, f: `ROWS(${formula})` };
  sheet.E2 = { t: "n", v: -1, f: `COLUMNS(${formula})` };
  sheet.G1 = { t: "s", v: "unchanged input" };
  sheet.G2 = { t: "n", v: 42, z: "0.00" };
  sheet["!ref"] = "A1:G3";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  const input = write(source, { type: "buffer", bookType: "xlsx" });
  const original = read(input, { cellNF: true }).Sheets.S!;
  let book = await readXlsx(input, context);
  const groups = book.sheets[0]!.formulaGroups;
  expect(book.sheets[0]!.cells.find(cell => cell.formula)!.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes, { cellNF: true }).Sheets.S!;
    for (const [row, cells] of values.entries()) for (const [column, value] of cells.entries()) {
      expect(saved[utils.encode_cell({ r: row, c: column })]).toMatchObject({ t: "n", v: expect.closeTo(value, 10), F: range });
    }
    expect(saved.A1!.f).toBe(formula);
    expect(saved.E1).toMatchObject({ t: "n", v: values.length, f: original.E1!.f });
    expect(saved.E2).toMatchObject({ t: "n", v: values[0]!.length, f: original.E2!.f });
    for (const address of ["G1", "G2"]) expect(saved[address]).toEqual(original[address]);
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(groups);
  }
});
