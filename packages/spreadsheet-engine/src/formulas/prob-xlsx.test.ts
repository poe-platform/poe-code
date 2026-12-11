import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["2006", "2008"] as const)("preserves PROB formulas and typed results through cache-free XLSX recalculation (%s)", async version => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["PROB(A1:A2,B1:B2,1)", "e", 7, "#DIV/0!"],
    ["PROB(A1:A2,B1:B2,1,2)", "e", 7, "#DIV/0!"],
    ["PROB(C1:C2,D1:D2,2)", "n", 0.75, 0.75],
    ["PROB(C1:C2,D1:D2,1,2)", "n", 1, 1],
    ["PROB(C1:C2,E1:E2,1,2)", "e", 36, "#NUM!"]
  ] as const;
  const sheet = utils.aoa_to_sheet([["Hi", "hi", 1, 0.25, 0.25], ["ho", "ho", 2, 0.75, 0.5]]);
  cases.forEach(([f], row) => { sheet[`F${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:F${cases.length}`;
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (let pass = 0; pass < 2; pass++) {
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual(cases.map(() => ({ kind: "blank" })));
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    const output = read(bytes);
    const saved = output.Sheets.Checks!;
    const reloaded = await readXlsx(bytes, context);
    cases.forEach(([formula, t, v, expected], row) => {
      expect(saved[`F${row + 1}`]).toMatchObject({ f: formula, t, v });
      const value = typeof expected === "number" ? { kind: "number", value: expected } : { kind: "error", value: expected };
      expect(reloaded.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 5))
        .toMatchObject({ value, cachedResult: value, formulaDirty: false });
      saved[`F${row + 1}`] = { t: "n", f: saved[`F${row + 1}`]!.f! };
    });
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith("!") || cell.f) continue;
      expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    if (pass === 0) book = await readXlsx(write(output, { type: "buffer", bookType: "xlsx" }), context);
  }
});
