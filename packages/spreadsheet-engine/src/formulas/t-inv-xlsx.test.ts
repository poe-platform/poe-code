import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["2006", "2008"] as const)("preserves Excel inverse-t endpoint errors and live formulas (%s)", async version => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Desktop Excel endpoint confirmed at https://github.com/ironcalc/IronCalc/pull/1807.
  // Recreate the cache-free reduced workbook in memory, plus live/native controls.
  const cases = [
    ["_xlfn.T.INV(0,1)", 7],
    ["_xlfn.T.INV(0,1.9)", 7],
    ["_xlfn.T.INV(0,TRUE)", 7],
    ['_xlfn.T.INV(0,"1")', 7],
    ["_xlfn.T.INV.2T(0,1)", 7],
    ["TINV(0,1)", 7],
    ["_xlfn.T.INV(0,2)", 36],
    ["_xlfn.T.INV(1,1)", 36],
    ["_xlfn.T.INV(-0.1,1)", 36],
    ["_xlfn.T.INV(0.5,1)", 0],
    ["_xlfn.T.INV(A1,B1)", 7],
    ["_xlfn.T.INV.2T(A1,B1)", 7],
    ["TINV(A1,B1)", 7],
    ["_xlfngnumeric.R.QT(0,1)", 36],
    ["_xlfngnumeric.TINV(0,1)", 36],
    ["_xlfngnumeric.R.QT(0.975,1.9)", 4.527118077100317]
  ] as const;
  const sheet = utils.aoa_to_sheet([[0, 1.9]]);
  cases.forEach(([f], row) => { sheet[`C${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:C${cases.length}`;
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(cases.map(() => ({ kind: "blank" })));
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    cases.forEach(([formula, expected], row) => {
      const live = formula.includes("A1");
      const value = pass === 1 && live ? formula.startsWith("_xlfn.T.INV(") ? 0 : 1 : expected;
      expect(saved[`C${row + 1}`]).toMatchObject({
        f: formula.startsWith("TINV(") ? formula.replace("TINV(", "_xlfn.T.INV.2T(") : formula,
        t: value === 7 || value === 36 ? "e" : "n",
        v: value === 7 || value === 36 ? value : expect.closeTo(value, 10)
      });
    });
    expect(saved.A1).toMatchObject({ t: "n", v: pass === 0 ? 0 : 0.5 });
    expect(saved.B1).toMatchObject({ t: "n", v: 1.9 });
    const reloaded = await readXlsx(bytes, context);
    // Change the probability after reopening to prove the exported formulas remain live.
    book = { ...reloaded, sheets: reloaded.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number", value: 0.5 } } : cell) })) };
  }
});

it.each(["2006", "2008"] as const)("recalculates finite extreme T.INV values with live XLSX formulas (%s)", async version => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Reduced from IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/T_INV_issue_1807.xlsx (Apache-2.0).
  // Its B16 cache is -3.183098861837907e299; the 1e-200 case uses the Cauchy identity.
  const sheet = utils.aoa_to_sheet([[1e-300, 1], [1e-200, 1], [.25, 1], [.75, 1], [.5, 1], [1e-300, 1.9]]);
  const expected = [-3.183098861837907e299, -3.183098861837907e199, -1, 1, 0, -3.183098861837907e299];
  expected.forEach((_, row) => { sheet[`C${row + 1}`] = { t: "n", f: `_xlfn.T.INV(A${row + 1},B${row + 1})` }; });
  sheet["!ref"] = "A1:C6";
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(expected.map(() => ({ kind: "blank" })));
  for (let pass = 0; pass < 2; pass++) {
    const before = structuredClone(book);
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(before);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    const reloaded = await readXlsx(bytes, context);
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith("!") || cell.f) continue;
      expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    expected.forEach((value, row) => {
      const cell = saved[`C${row + 1}`]!;
      expect(cell).toMatchObject({ f: expect.stringContaining(`_xlfn.T.INV(A${row + 1},`), t: "n" });
      expect(cell.f).toContain(`B${row + 1}`);
      expect(typeof cell.v).toBe("number");
      expect(Number.isFinite(cell.v)).toBe(true);
      expect(Math.abs((cell.v as number) - value)).toBeLessThanOrEqual(Math.max(1e-15, Math.abs(value) * 4e-13));
      expect(reloaded.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 2))
        .toMatchObject({ value: { kind: "number", value: cell.v }, cachedResult: { kind: "number", value: cell.v }, formulaDirty: false });
    });
    // Change a referenced input after reopening; the next pass must replace its cache.
    sheet.A1!.v = 1e-200;
    expected[0] = expected[1]!;
    book = { ...reloaded, sheets: reloaded.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number", value: 1e-200 } } : cell) })) };
  }
});
