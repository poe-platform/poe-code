import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["2006", "2008"] as const)("preserves modern t tails through cache-free XLSX recalculation (%s)", async version => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Reduced public T_DIST.xlsx cases, followed by reference and dependent-formula checks.
  const sheet = utils.aoa_to_sheet([["abc"], ['"TRUE"'], [2, 10.9]]);
  const formulas = [
    "_xlfn.T.DIST.RT(2,10)", "_xlfn.T.DIST.RT(-2,10)", "_xlfn.T.DIST.RT(0,10)",
    "_xlfn.T.DIST.2T(2,10)", "_xlfn.T.DIST.2T(-2,10)", "_xlfn.T.DIST.2T(0,10)",
    "TDIST(2,10,1)", "_xlfn.T.INV.2T(0.1,10)",
    "_xlfn.T.DIST.RT(A3,B3)", "_xlfn.T.DIST.2T(A3,B3)", "_xlfn.T.INV.2T(C4,10)"
  ];
  const expected = [0.03669401738537018, 0.9633059826146299, 0.5, 0.07338803477074037,
    "#NUM!", 1, 0.03669401738537018, 1.8124611228107335, 0.03669401738537018, 0.07338803477074037, 2];
  formulas.forEach((f, row) => { sheet[`C${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = "A1:C11";
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const original = structuredClone(book);
  for (let pass = 0; pass < 2; pass++) {
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual(formulas.map(() => ({ kind: "blank" })));
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    if (pass === 0) expect(book).toEqual(original);
    const output = read(bytes, { xlfn: true });
    const saved = output.Sheets.Checks!;
    for (const address of ["A1", "A2", "A3", "B3"]) {
      expect(saved[address]).toMatchObject({ t: sheet[address]!.t, v: sheet[address]!.v });
    }
    const reloaded = await readXlsx(bytes, context);
    formulas.forEach((formula, row) => {
      const value = expected[row]!;
      expect(saved[`C${row + 1}`]).toMatchObject(typeof value === "number"
        ? { f: formula, t: "n", v: expect.closeTo(value, 10) }
        : { f: formula, t: "e", v: 36 });
      const result = typeof value === "number" ? { kind: "number", value: expect.closeTo(value, 10) } : { kind: "error", value };
      expect(reloaded.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 2))
        .toMatchObject({ value: result, cachedResult: result, formulaDirty: false });
      saved[`C${row + 1}`] = { t: "n", f: saved[`C${row + 1}`]!.f! };
    });
    if (pass === 0) book = await readXlsx(write(output, { type: "buffer", bookType: "xlsx" }), context);
  }
});
