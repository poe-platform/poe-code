import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["2006", "2008"] as const)("recalculates MIRR with live formulas and typed XLSX caches (%s)", async version => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const sheet = utils.aoa_to_sheet([
    [-20, null, -20, -20], [5, null, 5, 5], ["Hello", null, 5, 0],
    [true, null, null, 5], [false], [5], [], [{ t: "e", v: 7 }]
  ]);
  const formulas = ["MIRR(A1:A7,0.1,0.2)", "MIRR(C1:C3,0.1,0.2)", "MIRR(D1:D4,0.1,0.2)",
    "MIRR(A1:A8,0.1,0.2)", 'MIRR({-20;5;"Hello";TRUE;FALSE;5},0.1,0.2)'];
  const expected = [Math.sqrt(11 / 20) - 1, Math.sqrt(11 / 20) - 1, Math.cbrt(12.2 / 20) - 1,
    "#DIV/0!", Math.sqrt(11 / 20) - 1];
  formulas.forEach((f, row) => { sheet[`B${row + 1}`] = { t: "n", f }; });
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const original = structuredClone(book);
  for (let pass = 0; pass < 2; pass++) {
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual(formulas.map(() => ({ kind: "blank" })));
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    if (pass === 0) expect(book).toEqual(original);
    const output = read(bytes);
    const saved = output.Sheets.Checks!;
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith("!") || cell.f) continue;
      expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    const reloaded = await readXlsx(bytes, context);
    formulas.forEach((formula, row) => {
      const value = expected[row]!;
      expect(saved[`B${row + 1}`]).toMatchObject(typeof value === "number"
        ? { f: formula, t: "n", v: expect.closeTo(value, 13) }
        : { f: formula, t: "e", v: 7 });
      const result = typeof value === "number" ? { kind: "number", value: expect.closeTo(value, 13) } : { kind: "error", value };
      expect(reloaded.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1))
        .toMatchObject({ value: result, cachedResult: result, formulaDirty: false });
      saved[`B${row + 1}`] = { t: "n", f: saved[`B${row + 1}`]!.f! };
    });
    if (pass === 0) book = await readXlsx(write(output, { type: "buffer", bookType: "xlsx" }), context);
  }
});
