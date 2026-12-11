import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/FINANCIAL/PDURATION.xlsx, Sheet1!D4/D5/D7/D8/D9/D11.
it.each(["2006", "2008"] as const)("roundtrips PDURATION errors, dependents and unchanged inputs in XLSX %s", async version => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const cases = [
    ["_xlfn.PDURATION(-0.2,100,200)", "#NUM!"],
    ["_xlfn.PDURATION(0,100,200)", "#NUM!"],
    ["_xlfn.PDURATION(0.2,0,200)", "#NUM!"],
    ["_xlfn.PDURATION(0.2,100,0)", "#NUM!"],
    ["_xlfn.PDURATION(0.2,-100,200)", "#NUM!"],
    ["_xlfn.PDURATION(0.2,100,-200)", "#NUM!"],
    ["_xlfn.PDURATION(0.2,100,200)", Math.log(2) / Math.log1p(0.2)],
    ["ERROR.TYPE(B1)", 6], ['IFERROR(B1,"invalid")', "invalid"],
    ["_xlfn.PDURATION(A6,A7,A8)", "#NUM!"],
    ["_xlfngnumeric.G_DURATION(0.2,-100,-200)", Math.log(2) / Math.log1p(0.2)],
    ["_xlfngnumeric.G_DURATION(0,100,200)", "#DIV/0!"],
    ["_xlfngnumeric.G_DURATION(0.2,-100,200)", "#VALUE!"],
    ["_xlfn.PDURATION(A4,100,200)", "#DIV/0!"]
  ] as const;
  const sheet = utils.aoa_to_sheet([["PDURATION inputs"], [0.333333333333333], [0.333333333333334], [], [true], [0.2], [-100], [200]]);
  sheet.A1 = { t: "n", f: "1/3" };
  sheet.A4 = { t: "n", f: "1/0" };
  cases.forEach(([f], row) => { sheet[`B${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  for (let pass = 0; pass < 2; pass++) {
    const before = structuredClone(book);
    const calculated = recalculateWorkbook(book, context, true);
    expect(book).toEqual(before);
    for (const [row, [, expected]] of cases.entries()) {
      expect(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)!.value).toEqual(
        typeof expected === "number" ? { kind: "number", value: expect.closeTo(expected, 12) }
          : { kind: expected === "invalid" ? "string" : "error", value: expected }
      );
    }
    const bytes = await createXlsxWriter(version)(calculated, [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    for (const [row, [f, expected]] of cases.entries()) {
      expect(saved[`B${row + 1}`]).toMatchObject(typeof expected === "number"
        ? { f, t: "n", v: expect.closeTo(expected, 12) }
        : expected === "invalid" ? { f, t: "s", v: expected } : { f, t: "e", w: expected });
    }
    for (const address of ["A2", "A3", "A5", "A6", "A7", "A8"]) {
      const { t, v } = sheet[address]!;
      expect(saved[address]).toMatchObject({ t, v });
    }
    expect(saved.A1).toMatchObject({ f: "1/3", t: "n", v: expect.closeTo(1 / 3, 14) });
    expect(saved.A4).toMatchObject({ f: "1/0", t: "e", w: "#DIV/0!" });
    book = await readXlsx(bytes, context);
  }
});
