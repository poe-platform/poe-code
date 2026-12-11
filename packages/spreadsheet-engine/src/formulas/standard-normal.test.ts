import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ["NORM.S.DIST(0,TRUE)", .5],
  ["NORM.S.DIST(0,FALSE)", .3989422804014327],
  ["NORM.S.DIST(1,TRUE)", .8413447460685429],
  ["NORM.S.DIST(-1,TRUE)", .15865525393145707],
  ["NORM.S.DIST(-1,FALSE)", .24197072451914337],
  ["NORM.S.DIST(0,2)", .5],
  ["NORM.S.DIST(0,0)", .3989422804014327],
  ["NORM.S.DIST(#N/A,TRUE)", "#N/A"],
  ["NORM.S.DIST(0,#DIV/0!)", "#DIV/0!"],
  ['NORM.S.DIST("bad",TRUE)', "#VALUE!"],
  ['NORM.S.DIST(0,"bad")', "#VALUE!"],
  ["IFERROR(NORM.S.DIST(0,TRUE),99)", .5],
  ["NORMSINV(NORM.S.DIST(0,TRUE))", 0],
  ["NORMSINV(.5)", 0],
  ["NORMDIST(0,0,1,TRUE)", .5]
] as const)("evaluates standard normal formulas: %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 14) } : { kind: "error", value: expected });
});

// Reduced from IronCalc's Apache-2.0 NORM_DIST.xlsx reference:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/STATISTICAL/NORM_DIST.xlsx
it.each(["2006", "2008"] as const)("recalculates live standard normal XLSX formulas (%s)", async version => {
  const input = await readFile(new URL("./fixtures/standard-normal.xlsx", import.meta.url));
  const original = Buffer.from(input);
  const book = await readXlsx(input, context);
  const before = structuredClone(book);
  for (const cell of book.sheets[0]!.cells) expect(cell.value).toEqual({ kind: "blank" });
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter(version)(calculated, [], context);
  const worksheet = new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml"));
  expect(worksheet).toContain("_xlfn.NORM.S.DIST(0,TRUE)");
  const saved = await readXlsx(bytes, context);
  expect(input).toEqual(original);
  expect(book).toEqual(before);
  expect(saved.sheets[0]!.cells).toHaveLength(5);
  for (const [row, expected] of [.5, .3989422804014327, 0, .5, .5].entries()) {
    const value = { kind: "number", value: expect.closeTo(expected, 14) };
    expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1))
      .toMatchObject({ formula: before.sheets[0]!.cells[row]!.formula, value, cachedResult: value, formulaDirty: false });
  }
});

it("matches Excel's standard normal reference values and preserves input types", async () => {
  const input = await readFile(new URL("./fixtures/standard-normal-reference.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const before = structuredClone(book);
  const calculated = recalculateWorkbook(book, context, true);
  const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
  const reference = before.sheets.find(sheet => sheet.name === "NORM.S.DIST NORM.S.INV")!;
  const output = saved.sheets.find(sheet => sheet.name === reference.name)!;
  for (const cell of reference.cells.filter(cell => cell.row >= 1 && cell.row <= 44 && cell.column <= 3)) {
    const actual = output.cells.find(candidate => candidate.row === cell.row && candidate.column === cell.column)!;
    expect(actual.formula).toBe(cell.formula);
    if (cell.formula && cell.value.kind === "number") {
      expect(actual.value.kind).toBe("number");
      if (actual.value.kind === "number") expect(actual.value.value).toBeCloseTo(cell.value.value, 12);
    } else expect(actual.value).toEqual(cell.value);
  }
  expect(book).toEqual(before);
});
