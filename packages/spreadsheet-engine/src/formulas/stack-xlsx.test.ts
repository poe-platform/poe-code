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
// xlsx/tests/calc_tests/LOOKUP_AND_REFERENCE/HSTACK_VSTACK.xlsx.
it("recalculates all four public spill matrices with their live formulas and typed caches", async () => {
  const input = await readFile(new URL("./fixtures/ironcalc-hstack-vstack.xlsx", import.meta.url));
  const before = read(input, { xlfn: true }).Sheets.Sheet1!;
  const book = await readXlsx(input, context);
  expect(book.sheets[0]!.formulaGroups).toHaveLength(4);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const after = read(bytes, { xlfn: true }).Sheets.Sheet1!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.t === "z") continue;
    expect(after[address], address).toMatchObject({ t: cell.t, v: cell.v });
    if (cell.f) expect(after[address]!.f, address).toBe(cell.f);
    if (cell.F) expect(after[address]!.F, address).toBe(cell.F);
  }
});

it("calculates every reduced scalar consumer", async () => {
  const input = await readFile(new URL("./fixtures/hstack-vstack.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const calculated = recalculateWorkbook(book, context, true);
  expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value)).toEqual([
    { kind: "number", value: 30 }, { kind: "error", value: "#N/A" },
    { kind: "number", value: 3 }, { kind: "number", value: 2 },
    { kind: "number", value: 8 }, { kind: "error", value: "#N/A" }
  ]);
});

it.each(["HSTACK", "VSTACK"])("refreshes %s caches after changing an input across XLSX round trips", async name => {
  const sheet = utils.aoa_to_sheet([[10, true, "10"], [20, "text", 30]]);
  const range = name === "HSTACK" ? "E1:J2" : "E1:G4";
  const formula = `_xlfn.${name}(A1:C2,A1:C2)`;
  utils.sheet_set_array_formula(sheet, range, formula);
  const bounds = utils.decode_range(range);
  for (let r = bounds.s.r; r <= bounds.e.r; r++) for (let c = bounds.s.c; c <= bounds.e.c; c++) {
    Object.assign(sheet[utils.encode_cell({ r, c })]!, { t: "n", v: 999 });
  }
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const start of [10, 40]) {
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
      cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: start } } : cell) })) };
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.S!;
    const inputs = [[start, true, "10"], [20, "text", 30]];
    for (let r = bounds.s.r; r <= bounds.e.r; r++) for (let c = bounds.s.c; c <= bounds.e.c; c++) {
      const value = inputs[r % 2]![(c - bounds.s.c) % 3]!;
      expect(saved[utils.encode_cell({ r, c })]).toMatchObject({
        t: typeof value === "number" ? "n" : typeof value === "boolean" ? "b" : "s", v: value, F: range
      });
    }
    expect(saved.E1!.f).toBe(formula);
    expect(saved.B1).toMatchObject({ t: "b", v: true });
    expect(saved.C1).toMatchObject({ t: "s", v: "10" });
    book = await readXlsx(bytes, context);
  }
});
