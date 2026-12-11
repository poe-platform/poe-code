import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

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
