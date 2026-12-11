import { readFile } from "node:fs/promises";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal,
  limits: defaultSsconvertLimits, environment: { env: {}, locale: "C", timezone: "UTC" } };

it.each([
  ["INDEX(BYROW({1,2,3;4,5,6},LAMBDA(x,MAX(x))),1,1)", 3],
  ["INDEX(BYCOL({1,2,3;4,5,6},LAMBDA(x,SUM(x))),1,1)", 5],
  ["INDEX(BYCOL({1,2,3;4,5,6},LAMBDA(x,SUM(x))),1,2)", 7],
  ["INDEX(BYROW({1,2,3;4,5,6},LAMBDA(x,MAX(x))),2,1)", 6],
  ["INDEX(BYCOL({1,2,3;4,5,6},LAMBDA(x,SUM(x))),1,3)", 9],
  ["ROWS(BYROW({1,2,3;4,5,6},LAMBDA(x,MAX(x))))", 2],
  ["COLUMNS(BYROW({1,2,3;4,5,6},LAMBDA(x,MAX(x))))", 1],
  ["ROWS(BYCOL({1,2,3;4,5,6},LAMBDA(x,SUM(x))))", 1],
  ["COLUMNS(BYCOL({1,2,3;4,5,6},LAMBDA(x,SUM(x))))", 3],
  ["SUM(BYROW({1,2,3;4,5,6},LAMBDA(x,SUM(x*x))))", 91],
  ["LET(y,10,SUM(BYROW({1,2;3,4},LAMBDA(x,SUM(x)+y))))", 30],
  ["LET(x,10,SUM(BYCOL({1,2;3,4},LAMBDA(x,SUM(x))))+x)", 20],
  ["SUM(BYROW({1,2;3,4},LAMBDA(x,SUM(BYCOL(x,LAMBDA(y,SUM(y)))))))", 10],
  ["BYROW(7,LAMBDA(x,SUM(x)))", 7],
  ["BYROW(7,LAMBDA(x,ISOMITTED(x)))", false],
  ["BYCOL({1;2},(LAMBDA(x,ROWS(x))))", 2],
  ["BYROW({1,2},LAMBDA(x,1/0))", "#DIV/0!"],
  ["BYCOL({1;2},LAMBDA(x,y,SUM(x)))", "#VALUE!"],
  ["BYROW({1,2},LAMBDA(7))", "#VALUE!"],
  ["BYROW({1,2},LAMBDA(1,7))", "#VALUE!"],
  ["BYROW({1,2},7)", "#VALUE!"],
  ["BYCOL({1;2})", "#VALUE!"],
  ["BYROW({1,2},LAMBDA(x,SUM(x)),1)", "#VALUE!"],
  ["BYROW({1,2},LAMBDA(x,x))", "#CALC!"],
  ["BYCOL({1;2},LAMBDA(x,x+1))", "#CALC!"],
  ["BYROW({1,2},LAMBDA(x,{1;2}))", "#CALC!"],
  ["BYROW({1,2},LAMBDA(x,TRUE))", true],
  ['BYCOL({1;2},LAMBDA(x,"ok"))', "ok"]
])("evaluates %s", (formula, value) => {
  const parsed = parseExpression(formula, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid formula");
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({
    kind: typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : value.startsWith("#") ? "error" : "string", value
  });
});

it.each(["BYROW", "BYCOL"])("preserves live %s arrays, dimensions and changed ranges across XLSX round trips", async name => {
  const sheet = utils.aoa_to_sheet([[1, 2, 3], [4, 5, 6]]);
  const range = name === "BYROW" ? "E1:E2" : "E1:G1";
  const formula = `_xlfn.${name}(A1:C2,_xlfn.LAMBDA(_xlpm.x,${name === "BYROW" ? "MAX" : "SUM"}(_xlpm.x)))`;
  utils.sheet_set_array_formula(sheet, range, formula);
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const first of [1, 10]) {
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: first } } : cell) })) };
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.S!;
    const values = name === "BYROW" ? [Math.max(first, 3), 6] : [first + 4, 7, 9];
    values.forEach((value, i) => expect(saved[utils.encode_cell({ r: name === "BYROW" ? i : 0, c: name === "BYROW" ? 4 : 4 + i })])
      .toMatchObject({ t: "n", v: value, F: range }));
    expect(saved.E1!.f).toBe(formula);
    book = await readXlsx(bytes, context);
  }
});

it("matches the independent Excel BYROW/BYCOL cached arrays", async () => {
  const input = await readFile(new URL("./fixtures/ironcalc-byrow-bycol.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Sheet1!;
  const book = await readXlsx(input, context);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const after = read(bytes, { xlfn: true }).Sheets.Sheet1!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.t === "z") continue;
    expect(after[address], address).toMatchObject({ t: cell.t, v: cell.v });
    if (cell.f) expect(after[address]!.f, address).toBe(cell.f.replaceAll(", ", ","));
    if (cell.F) expect(after[address]!.F, address).toBe(cell.F);
  }
});
