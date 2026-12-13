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
  ["ironcalc-isomitted.xlsx", { A6: 6, A7: 36 }],
  ["lambda-optional.xlsx", { B2: 6, B3: 36, B4: 6, B5: 36, B6: 0 }]
] as const)("recalculates persisted optional parameters and retains XLSX formulas in %s", async (fixture, expected) => {
  const input = await readFile(new URL(`./fixtures/${fixture}`, import.meta.url));
  const source = read(input, { xlfn: true });
  const before = source.Sheets[source.SheetNames[0]!]!;
  const imported = await readXlsx(input, context);
  const calculated = recalculateWorkbook(imported, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const after = read(bytes, { xlfn: true }).Sheets[source.SheetNames[0]!]!;
  for (const [address, value] of Object.entries(expected)) {
    expect(after[address], address).toMatchObject({ t: "n", v: value, F: address });
  }
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.t === "z") continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f.replaceAll(", ", ","));
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
    if (fixture === "ironcalc-isomitted.xlsx") expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  const restored = await readXlsx(bytes, context);
  expect(restored.sheets[0]!.formulaGroups).toEqual(imported.sheets[0]!.formulaGroups);
  expect(restored.sheets[0]!.cells.map(cell => cell.value)).toEqual(calculated.sheets[0]!.cells.map(cell => cell.value));
  expect(recalculateWorkbook(restored, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(calculated.sheets[0]!.cells.map(cell => cell.value));
});

it("keeps optional omission distinct from supplied values through XLSX recalculation and reload", async () => {
  const sheet = utils.aoa_to_sheet([[12, 3]]);
  const cases = [
    ["A1", true], ["A1,", true], ["A1,0", false], ["A1,FALSE", false],
    ['A1,""', false], ["A1,C1", false], ["A1,B1", false], ["A1,A1:B1", false], ["A1,{1,2}", false]
  ] as const;
  for (const [row, [args]] of cases.entries()) sheet[`D${row + 1}`] = {
    t: "n", v: 999, f: `_xlfn.LAMBDA(_xlpm.a,_xlop.b,_xlfn.ISOMITTED(_xlpm.b))(${args})`
  };
  sheet.E1 = { t: "n", v: 999,
    f: "_xlfn.LAMBDA(_xlpm.a,_xlop.b,IF(_xlfn.ISOMITTED(_xlpm.b),_xlpm.a/2,_xlpm.a*_xlpm.b))(A1,B1)" };
  sheet.E2 = { t: "n", v: 999,
    f: "_xlfn.LAMBDA(_xlpm.a,_xlop.b,IF(_xlfn.ISOMITTED(_xlpm.b),_xlpm.a/2,_xlpm.a*_xlpm.b))(A1)" };
  sheet["!ref"] = `A1:E${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const amount of [12, 20]) {
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: amount } } : cell) })) };
    const calculated = recalculateWorkbook(book, context, true);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.S!;
    for (const [row, [, value]] of cases.entries()) {
      const address = `D${row + 1}`;
      expect(saved[address], address).toMatchObject({ t: "b", v: value, f: sheet[address]!.f });
    }
    expect(saved.E1).toMatchObject({ t: "n", v: amount * 3, f: sheet.E1.f });
    expect(saved.E2).toMatchObject({ t: "n", v: amount / 2, f: sheet.E2.f });
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(calculated.sheets[0]!.cells.map(cell => cell.value));
  }
});

it.each([
  ["LAMBDA(_xlop.x,ISOMITTED(_xlpm.x))()", "boolean", true],
  ["LAMBDA(_xlop.x,_xlop.y,ISOMITTED(_xlpm.y))()", "boolean", true],
  ["LAMBDA(_xlop.x,_XLPM.X)(3)", "number", 3],
  ["LAMBDA(_xlop.x,LET(y,_xlpm.x,ISOMITTED(y)))()", "boolean", true],
  ["LET(_xlpm.x,9,LAMBDA(_xlop.x,ISOMITTED(_xlpm.x))())", "boolean", true],
  ["LAMBDA(_xlop.x,LAMBDA(_xlpm.x,ISOMITTED(_xlpm.x))(0))()", "boolean", false],
  ["LET(f,LAMBDA(_xlop.x,ISOMITTED(_xlpm.x)),f())", "boolean", true],
  ["LAMBDA(_xlpm.x,_xlop.y,_xlpm.x)()", "error", "#VALUE!"],
  ["LAMBDA(_xlop.x,_xlpm.y,_xlpm.y)(1)", "error", "#VALUE!"],
  ["LAMBDA(_xlop.x,_xlpm.x)(1,2)", "error", "#VALUE!"],
  ["LAMBDA(_xlop.x,_xlpm.X,1)(1,2)", "error", "#VALUE!"],
  ["MAP({1,2},LAMBDA(_xlpm.x,_xlop.y,_xlpm.x))", "error", "#VALUE!"]
])("preserves optional parameter scope and argument validation: %s", (formula, kind, value) => {
  const parsed = parseExpression(formula, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid formula");
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
});
