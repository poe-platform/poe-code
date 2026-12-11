import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["2006", "2008"] as const)("roundtrips live SERIESSUM formulas and typed results (%s)", async version => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const sheet = utils.aoa_to_sheet([[true, 1], [false, 2], [1, 3], [2], [-1]]);
  const cases = [
    ["SERIESSUM(TRUE,0,1,{1,2,3})", "#VALUE!"],
    ["SERIESSUM(A1,0,1,B1:B3)", "#VALUE!"],
    ["SERIESSUM(FALSE,0,1,{1,2,3})", "#VALUE!"],
    ["SERIESSUM(A2,0,1,B1:B3)", "#VALUE!"],
    ["SERIESSUM(A3,0,1,B1:B3)", 6],
    ["SERIESSUM(A4,0,1,B1:B3)", 17],
    ["SERIESSUM(A5,0,2,B1:B3)", 6],
    ["SERIESSUM(0.5,1,2,{2,2,2})", 1.3125],
    ["ABS(A1)", 1]
  ] as const;
  cases.forEach(([f], row) => { sheet[`C${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = "A1:C9";
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (let pass = 0; pass < 2; pass++) {
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual(cases.map(() => ({ kind: "blank" })));
    const original = structuredClone(book);
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const output = read(bytes), saved = output.Sheets.Checks!;
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith("!") || cell.f) continue;
      expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    const reloaded = await readXlsx(bytes, context);
    cases.forEach(([formula, value], row) => {
      expect(saved[`C${row + 1}`]).toMatchObject(typeof value === "number"
        ? { f: formula, t: "n", v: value } : { f: formula, t: "e", v: 15 });
      const result = { kind: typeof value === "number" ? "number" : "error", value };
      expect(reloaded.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 2))
        .toMatchObject({ value: result, cachedResult: result, formulaDirty: false });
      saved[`C${row + 1}`] = { t: "n", f: saved[`C${row + 1}`]!.f! };
    });
    if (pass === 0) book = await readXlsx(write(output, { type: "buffer", bookType: "xlsx" }), context);
  }
});
