import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/SMALL_LARGE.xlsx, Sheet1!J3/H4/J4.
it("preserves SMALL/LARGE formulas and inputs while saving coerced numbers and error types", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ['"3.4",1', "n", 3.4], ["TRUE,1", "n", 1], ["FALSE,1", "n", 0],
    ['"Hello",1', "e", 15], // #VALUE!
    ["A1,1", "e", 36], ["A2,1", "e", 36], ["A3,1", "e", 36], // #NUM!
    ["{1,2,3},2", "n", 2], ["A1:A4,1", "n", 7],
    ['{"Hello",TRUE,FALSE},1', "e", 36]
  ] as const;
  const sheet = utils.aoa_to_sheet([["3.4"], [true], [false], [7]]);
  for (const [column, name] of [["B", "SMALL"], ["C", "LARGE"]]) {
    for (let row = 0; row < cases.length; row++) {
      sheet[`${column}${row + 1}`] = { t: "n", v: 99, f: `${name}(${cases[row]![0]})` };
    }
  }
  sheet["!ref"] = `A1:C${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const book = await readXlsx(input, context);
  const original = structuredClone(book);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const before = read(input).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const column of ["B", "C"]) {
    for (let row = 0; row < cases.length; row++) {
      const [, t, v] = cases[row]!;
      expect(after[`${column}${row + 1}`]).toMatchObject({ t, v });
    }
  }
});

it.each(["2006", "2008"] as const)("round-trips fractional ranks with typed caches and live formulas (%s)", async version => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Microsoft 365 results from IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // xlsx/tests/calc_tests/STATISTICAL/SMALL_LARGE_issue_1815.xlsx (Apache-2.0).
  // Recreate uncached formulas in memory; error values are Excel's typed cache codes.
  const ranks = [
    ["0", "e", 36, 36], ["0.5", "e", 36, 36], ["0.999", "e", 36, 36],
    ["1", "n", 1, 8], ["1.2", "n", 1, 5], ["1.5", "n", 1, 5],
    ["1.9", "n", 1, 5], ["2", "n", 3, 5], ["2.5", "n", 3, 3],
    ["3.999", "n", 5, 1], ["4", "n", 8, 1], ["4.0001", "e", 36, 36],
    ["4.5", "e", 36, 36], ["-3.2", "e", 36, 36],
    ["TRUE", "n", 1, 8], ["FALSE", "e", 36, 36], ['"2"', "n", 3, 5],
    ['"abc"', "e", 15, 15], ["B1", "n", 1, 5], ["B2", "n", 1, 8],
    ["B3", "e", 36, 36], ["B4", "n", 3, 5], ["B5", "e", 36, 36],
    ["", "e", 36, 36], ["1/0", "e", 7, 7], ["NA()", "e", 42, 42]
  ] as const;
  const sheet = utils.aoa_to_sheet([[1, 1.9], [3, true], [5, false], [8, "2"]]);
  const cases = ranks.flatMap(([rank, t, small, large]) => [
    { f: `SMALL(A1:A4,${rank})`, t, v: small },
    { f: `LARGE(A1:A4,${rank})`, t, v: large }
  ]);
  cases.push(
    { f: "SMALL({8,1,5,3},1.9)", t: "n", v: 1 },
    { f: "LARGE({8,1,5,3},1.5)", t: "n", v: 5 },
    { f: "_xlfngnumeric.SMALL(A1:A4,1.9)", t: "n", v: 3 },
    { f: "_xlfngnumeric.LARGE(A1:A4,1.9)", t: "n", v: 5 }
  );
  cases.forEach(({ f }, row) => { sheet[`C${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:C${cases.length}`;
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(cases.map(() => ({ kind: "blank" })));
  for (let pass = 0; pass < 2; pass++) {
    const original = structuredClone(book);
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    const reloaded = await readXlsx(bytes, context);
    cases.forEach(({ f, t, v }, row) => {
      const changed = pass === 1 && f.endsWith(",B1)");
      const expected = changed ? { t: "e", v: 36 } : { t, v };
      expect(saved[`C${row + 1}`], f).toMatchObject({ f, ...expected });
      const cell = reloaded.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 2)!;
      expect(cell.formula).toBeTruthy();
      expect(cell.formulaDirty).toBe(false);
      expect(cell.cachedResult).toEqual(cell.value);
      expect(cell.value.kind).toBe(expected.t === "e" ? "error" : "number");
    });
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith("!") || cell.f) continue;
      expect(saved[address]).toMatchObject({ t: cell.t, v: address === "B1" && pass === 1 ? 0.5 : cell.v });
    }
    // A reopened rank reference changes from a valid fraction to an invalid one.
    book = { ...reloaded, sheets: reloaded.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 0 && cell.column === 1 ? { ...cell, value: { kind: "number", value: 0.5 } } : cell) })) };
  }
});
