import { expect, it } from "vitest";
import { read, utils, write, type CellObject } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Reduced ASCII cases from IronCalc CHAR_issue_1663.xlsx, revision
// cbb40012a4e3a69a989058ce0e24e17438668522 (Apache-2.0).
const cases = [
  ['INDEX(CHAR({72,73,74}),1,3)', "string", "J"],
  ['INDEX(CHAR({65,66;67,68}),2,1)', "string", "C"],
  ['CONCAT(CHAR({72,105}))', "string", "Hi"],
  ['INDEX(CHAR({65,0,66}),1,2)', "error", "#VALUE!"],
  ['INDEX(CHAR({65,0,66}),1,3)', "string", "B"],
  ['INDEX(CHAR({#DIV/0!,66}),1,1)', "error", "#DIV/0!"],
  ['INDEX(CHAR({#DIV/0!,66}),1,2)', "string", "B"],
  ['CONCAT(CHAR({65,0,66}))', "error", "#VALUE!"],
  ['CONCAT(CHAR({65,66;67,68}))', "string", "ABCD"],
  ['INDEX(CHAR({65,"invalid",66}),1,2)', "error", "#VALUE!"],
  ['INDEX(CHAR({65,"invalid",66}),1,3)', "string", "B"],
  ['CHAR(65)', "string", "A"],
  ['INDEX({"H","I","J"},1,3)', "string", "J"],
  ['ROWS(CHAR({65,66;67,68}))', "number", 2],
  ['COLUMNS(CHAR({65,66;67,68}))', "number", 2]
] as const;

it.each(cases)("evaluates Excel CHAR arrays in %s", (formula, kind, value) => {
  const parsed = parseExpression("=" + formula, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(serializeExpression(parsed.document, excelGrammar, false)).toBe("=" + (formula.startsWith("CONCAT(") ? "_xlfn." : "") + formula);
  const book = { sheets: [{ id: "s", name: "Checks", cells: [{ row: 0, column: 0,
    formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" as const }
  }] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual({ kind, value });
});

it("evaluates CHAR argument expressions as arrays within the existing resource limit", () => {
  const book = { sheets: [{ id: "s", name: "Checks", cells: [{ row: 0, column: 0,
    formula: "=CONCAT(EXCEL.CHAR({64,65}+1))", value: { kind: "blank" as const }
  }] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value: "AB" });
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, cells: 1 } }, true)).toThrow("array limit");
});

it("preserves native CHAR scalar evaluation", () => {
  const book = { sheets: [{ id: "s", name: "Checks", cells: [{ row: 0, column: 0,
    formula: "=CONCAT(CHAR({72,105}))", value: { kind: "blank" as const }
  }] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value: "H" });
});

it("round-trips live CHAR arrays and typed caches through XLSX 2008", async () => {
  let source = utils.book_new();
  const sheet = utils.aoa_to_sheet([[72, 73, 74], [105], ["72"], ["105"]]);
  const expected: CellObject[] = cases.map(([f, kind, value]) => ({ f, t: kind === "number" ? "n" : kind === "error" ? "e" : "s",
    v: kind === "error" ? value === "#VALUE!" ? 15 : 7 : value }));
  expected.push({ f: "CONCAT(CHAR(A1:A2))", t: "s", v: "Hi" },
    { f: "CONCAT(CHAR(A3:A4))", t: "s", v: "Hi" },
    { f: "INDEX(CHAR(A1:C1),1,3)", t: "s", v: "J" });
  for (const [row, { f }] of expected.entries()) sheet[`D${row + 1}`] = { f, t: "n" };
  sheet["!ref"] = `A1:D${expected.length}`;
  utils.book_append_sheet(source, sheet, "Checks");
  for (let pass = 0; pass < 2; pass++) {
    for (const cell of Object.values(source.Sheets.Checks!)) if (cell.f) delete cell.v;
    const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
    const book = await readXlsx(input, context);
    const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
    expect(formulas).toHaveLength(expected.length);
    for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
    const original = structuredClone(book);
    source = read(await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context), { xlfn: true });
    expect(book).toEqual(original);
    for (const [row, cell] of expected.entries()) {
      const f = cell.f!.startsWith("CONCAT(") ? "_xlfn." + cell.f : cell.f;
      expect(source.Sheets.Checks![`D${row + 1}`]).toMatchObject({ ...cell, f });
    }
    for (const address of ["A1", "B1", "C1", "A2", "A3", "A4"]) expect(source.Sheets.Checks![address]).toMatchObject(sheet[address]!);
  }
});
