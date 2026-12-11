import { readFile } from "node:fs/promises";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// MIT-licensed Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/SEQUENCE.xlsx.
it("recalculates every public Excel SEQUENCE array and preserves formulas and bounds", async () => {
  const input = await readFile(new URL("./fixtures/sequence.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Sheet1!;
  const book = await readXlsx(input, context);
  const calculated = recalculateWorkbook(book, context, true);
  for (const row of [15, 17]) expect(calculated.sheets[0]!.cells.find(cell => cell.row === row && cell.column === (row === 15 ? 2 : 4))!.value)
    .toEqual({ kind: "error", value: "#CALC!" });
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const after = read(bytes, { xlfn: true }).Sheets.Sheet1!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.t === "z") continue;
    // Excel encodes #CALC! as #VALUE! plus rich-value metadata in this fixture.
    if (address === "C16" || address === "E18") {
      expect(after[address]!.t).toBe("e");
    } else if (cell.t === "n") expect(after[address]!.v).toBeCloseTo(cell.v as number, 12);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    if (cell.F) expect(after[address]!.F).toBe(cell.F);
  }
  expect(book.sheets[0]!.formulaGroups!.length).toBeGreaterThan(10);
});

it("replaces stale array caches and refreshes dependent totals after changing a typed input", async () => {
  const sheet = utils.aoa_to_sheet([[10, true, "10"]]);
  utils.sheet_set_array_formula(sheet, "B2:D3", "_xlfn.SEQUENCE(2,3,A1,2)");
  for (const address of ["B2", "C2", "D2", "B3", "C3", "D3"]) Object.assign(sheet[address]!, { t: "n", v: 999 });
  sheet.F2 = { t: "n", v: 999, f: "SUM(B2:D3)" };
  sheet["!ref"] = "A1:F3";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const start of [10, 20]) {
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: start } } : cell) })) };
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.S!;
    for (const [index, address] of ["B2", "C2", "D2", "B3", "C3", "D3"].entries()) {
      expect(saved[address]).toMatchObject({ t: "n", v: start + index * 2, F: "B2:D3" });
    }
    expect(saved.B2!.f).toBe("_xlfn.SEQUENCE(2,3,A1,2)");
    expect(saved.F2).toMatchObject({ t: "n", v: 6 * start + 30, f: "SUM(B2:D3)" });
    expect(saved.B1).toMatchObject({ t: "b", v: true });
    expect(saved.C1).toMatchObject({ t: "s", v: "10" });
    book = await readXlsx(bytes, context);
  }
});
