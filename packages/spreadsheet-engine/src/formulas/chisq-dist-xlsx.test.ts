import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["2006", "2008"] as const)("preserves CHISQ.DIST formulas, types and inputs through cache-free XLSX recalculation (%s)", async version => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const sheet = utils.aoa_to_sheet([
    [8, 3.34, true], [12.3, 7.2, false], [8, 0.9, true], [8, 0.9, false],
    [8, 3, true], [12.3, 7, false], [8, 3.34], [8, 3.34], [12.3, 7.2]
  ]);
  const formulas = Array.from({ length: 6 }, (_, row) => `_xlfn.CHISQ.DIST(A${row + 1},B${row + 1},C${row + 1})`);
  formulas.push("_xlfn.CHISQ.DIST.RT(A7,B7)", "_xlfngnumeric.R.PCHISQ(A8,B8)", "_xlfngnumeric.R.DCHISQ(A9,B9)");
  formulas.forEach((f, row) => { sheet[`D${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = "A1:D9";
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const original = structuredClone(book);
  const expected = [0.9539882943107687, 0.030107210682426052, "#NUM!", "#NUM!",
    0.9539882943107687, 0.030107210682426052, 0.04601170568923137, 0.9406248266039202, 0.03228039895653527];
  for (let pass = 0; pass < 2; pass++) {
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual(formulas.map(() => ({ kind: "blank" })));
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    if (pass === 0) expect(book).toEqual(original);
    const output = read(bytes, { xlfn: true });
    const saved = output.Sheets.Checks!;
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith("!") || cell.f) continue;
      expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    const reloaded = await readXlsx(bytes, context);
    formulas.forEach((formula, row) => {
      const value = expected[row]!;
      expect(saved[`D${row + 1}`]).toMatchObject(typeof value === "number"
        ? { f: formula, t: "n", v: expect.closeTo(value, 13) }
        : { f: formula, t: "e", v: 36 });
      const result = typeof value === "number" ? { kind: "number", value: expect.closeTo(value, 13) } : { kind: "error", value };
      expect(reloaded.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 3))
        .toMatchObject({ value: result, cachedResult: result, formulaDirty: false });
      // Re-import the saved formula with its result cache removed by an independent writer.
      saved[`D${row + 1}`] = { t: "n", f: saved[`D${row + 1}`]!.f! };
    });
    if (pass === 0) book = await readXlsx(write(output, { type: "buffer", bookType: "xlsx" }), context);
  }
});
