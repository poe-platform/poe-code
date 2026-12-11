import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each(["2006", "2008"] as const)("recalculates live PHI formulas through cache-free XLSX round trips (%s)", async version => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // PHI.xlsx from IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // plus symmetric inputs, finite tails, typed errors and an independent control.
  const inputs = [0, 1, -1, 2, -2, 4, -4, -3, 2.3, 3.45, 10, -10];
  const densities = [0.3989422804014327, 0.24197072451914337, 0.24197072451914337,
    0.05399096651318806, 0.05399096651318806, 0.00013383022576488537, 0.00013383022576488537,
    0.0044318484119380075, 0.028327037741601186, 0.0010382812956614103,
    7.69459862670642e-23, 7.69459862670642e-23];
  const cases: [string, number | string][] = densities.map((value, row) => [`_xlfn.PHI(A${row + 1})`, value]);
  cases.push(['_xlfn.PHI("bad")', "#VALUE!"], ["_xlfn.PHI(1/0)", "#DIV/0!"],
    ["EXP(-1/2)/SQRT(2*PI())", 0.24197072451914337], ["TYPE(B1)", 1], ["ERROR.TYPE(B13)", 3]);
  const sheet = utils.aoa_to_sheet(inputs.map(value => [value]));
  sheet.C1 = { t: "s", v: "standard normal density" };
  sheet.C2 = { t: "b", v: true };
  cases.forEach(([f], row) => { sheet[`B${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:C${cases.length}`;
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (let pass = 0; pass < 2; pass++) {
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual(cases.map(() => ({ kind: "blank" })));
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    const output = read(bytes, { xlfn: true }), saved = output.Sheets.Checks!;
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith("!") || cell.f) continue;
      expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    const reloaded = await readXlsx(bytes, context);
    cases.forEach(([f, expected], row) => {
      const cell = saved[`B${row + 1}`]!;
      expect(cell.f).toBe(f);
      const value = reloaded.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)!.value;
      if (typeof expected === "number") {
        expect(cell.t).toBe("n");
        expect(Number(cell.v) / expected).toBeCloseTo(1, 13);
        expect(value).toEqual({ kind: "number", value: cell.v });
      } else {
        expect(cell).toMatchObject({ t: "e", v: expected === "#VALUE!" ? 15 : 7 });
        expect(value).toEqual({ kind: "error", value: expected });
      }
      saved[`B${row + 1}`] = { t: "n", f: cell.f! };
    });
    if (pass === 0) book = await readXlsx(write(output, { type: "buffer", bookType: "xlsx" }), context);
  }
});
