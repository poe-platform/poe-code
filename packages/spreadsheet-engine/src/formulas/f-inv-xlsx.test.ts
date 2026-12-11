import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["2006", "2008"] as const)("preserves F.INV and R.QF semantics through cache-free XLSX recalculation (%s)", async version => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const sheet = utils.aoa_to_sheet([
    [0.4733220523344033, 2.4, 3], [0.40509259259259256, 4, 2.4], [0.5, 0.9, 3],
    [0.4733220523344033, 2, 3], [0.40509259259259256, 4, 2], [0.5, 3, 0.9]
  ]);
  const cases = [
    ["_xlfn.F.INV(A1,B1,C1)", 0.8],
    ["_xlfn.F.INV(A2,B2,C2)", 0.8753979410454287],
    ["_xlfn.F.INV(A3,B3,C3)", "#NUM!"],
    ["_xlfn.F.INV(A4,B4,C4)", 0.8],
    ["_xlfn.F.INV(A5,B5,C5)", 0.8753979410454287],
    ["_xlfn.F.INV(A6,B6,C6)", "#NUM!"],
    ["_xlfn.F.INV.RT(0.5266779476655967,B1,C1)", 0.8],
    ["_xlfn.F.INV.RT(0.5949074074074074,B2,C2)", 0.8753979410454287],
    ["_xlfngnumeric.R.QF(A1,B1,C1)", 0.8582933565397783],
    ["_xlfngnumeric.R.QF(A2,B2,C2)", 0.8390706803401027],
    ["_xlfngnumeric.R.QF(A3,B3,C3)", 0.5312100456009983],
    ["_xlfngnumeric.R.QF(0.5266779476655967,B1,C1,FALSE)", 0.8582933565397783],
    ["IFERROR(D3,99)", 99],
    ["ERROR.TYPE(D6)", 6]
  ] as const;
  cases.forEach(([f], row) => { sheet[`D${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:D${cases.length}`;
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (let pass = 0; pass < 2; pass++) {
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual(cases.map(() => ({ kind: "blank" })));
    const original = structuredClone(book);
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const output = read(bytes, { xlfn: true }), saved = output.Sheets.Checks!;
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith("!") || cell.f) continue;
      expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    const reloaded = await readXlsx(bytes, context);
    cases.forEach(([formula, expected], row) => {
      expect(saved[`D${row + 1}`]).toMatchObject(typeof expected === "number"
        ? { f: formula, t: "n", v: expect.closeTo(expected, 12) } : { f: formula, t: "e", v: 36 });
      const value = typeof expected === "number"
        ? { kind: "number", value: expect.closeTo(expected, 12) } : { kind: "error", value: expected };
      expect(reloaded.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 3))
        .toMatchObject({ value, cachedResult: value, formulaDirty: false });
      saved[`D${row + 1}`] = { t: "n", f: saved[`D${row + 1}`]!.f! };
    });
    if (pass === 0) book = await readXlsx(write(output, { type: "buffer", bookType: "xlsx" }), context);
  }
});
