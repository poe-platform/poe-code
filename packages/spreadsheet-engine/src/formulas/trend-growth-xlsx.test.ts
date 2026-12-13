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

it("matches independent Excel TREND and GROWTH spill caches and multivariate controls", async () => {
  const input = await readFile(new URL("./fixtures/ironcalc-regression-trend-growth.xlsx", import.meta.url));
  const before = read(input);
  const book = await readXlsx(input, context);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const after = read(bytes);
  for (const [name, ranges] of [
    ["TREND", ["F20:H20", "F21:H21", "F22:G22", "F23:G23", "F24:F25", "F26:F27", "F28:G29", "F31", "F32", "F33:F34"]],
    ["GROWTH", ["F29:F30", "F31:G31", "F32:G33", "F34", "F35:F36", "F37:G37"]]
  ] as const) {
    for (const range of ranges) {
      const bounds = utils.decode_range(range);
      for (let r = bounds.s.r; r <= bounds.e.r; r++) for (let c = bounds.s.c; c <= bounds.e.c; c++) {
        const address = utils.encode_cell({ r, c });
        const expected = before.Sheets[name]![address]!;
        expect(after.Sheets[name]![address], `${name}!${address}`).toMatchObject({
          t: "n", v: expect.closeTo(expected.v as number, 10), F: expected.F
        });
        if (expected.f) expect(after.Sheets[name]![address]!.f).toBe(expected.f.split(" ").join(""));
      }
    }
  }
});

for (const name of ["TREND", "GROWTH"]) for (const horizontal of [false, true]) {
  it.each([
    { targets: "G1:H1", output: "J1:K1", values: [[4, 5]] },
    { targets: "G1:G2", output: "J1:J2", values: [[4], [6]] },
    { targets: "G1:H2", output: "J1:K2", values: [[4, 5], [6, 7]] }
  ])(`${name} round trips uncached $targets predictions with ${horizontal ? "horizontal" : "vertical"} training data`, async ({ targets, output, values }) => {
    const sheet = utils.aoa_to_sheet([[1, 2], [2, 4], [3, 7], [], [1, 2, 3], [2, 4, 7]]);
    utils.sheet_add_aoa(sheet, [[4, 5], [6, 7]], { origin: "G1" });
    utils.sheet_add_aoa(sheet, [[true, "5"]], { origin: "A8" });
    const formula = `${name}(${horizontal ? "A6:C6,A5:C5" : "B1:B3,A1:A3"},${targets})`;
    utils.sheet_set_array_formula(sheet, output, formula);
    const source = utils.book_new(); utils.book_append_sheet(source, sheet, "S");
    const input = write(source, { type: "buffer", bookType: "xlsx" });
    const original = read(input).Sheets.S!;
    let book = await readXlsx(input, context);
    const groups = book.sheets[0]!.formulaGroups;
    expect(groups).toHaveLength(1);
    expect(book.sheets[0]!.cells.find(cell => cell.formula)!.value).toEqual({ kind: "blank" });
    for (const firstTarget of [4, 8]) {
      book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell =>
        cell.row === 0 && cell.column === 6 ? { ...cell, value: { kind: "number" as const, value: firstTarget } } : cell) })) };
      const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
      const saved = read(bytes).Sheets.S!;
      book = await readXlsx(bytes, context);
      expect(book.sheets[0]!.formulaGroups).toEqual(groups);
      expect(saved.J1!.f).toBe(formula);
      for (const [row, cells] of values.entries()) for (const [column, originalX] of cells.entries()) {
        const x = row === 0 && column === 0 ? firstTarget : originalX;
        const expected = name === "TREND" ? 2.5 * x - 2 / 3
          : Math.exp(Math.log(56) / 3 + (x - 2) * Math.log(3.5) / 2);
        const value = { kind: "number", value: expect.closeTo(expected, 10) };
        expect(saved[utils.encode_cell({ r: row, c: column + 9 })]).toMatchObject({ t: "n", v: expect.closeTo(expected, 10), F: output });
        const cell = book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column + 9)!;
        expect(cell.value).toEqual(value);
        if (row === 0 && column === 0) expect(cell).toMatchObject({ cachedResult: value, formulaDirty: false });
      }
      for (const [address, cell] of Object.entries(original)) {
        if (address.startsWith("!") || cell.F || address === "G1") continue;
        expect(saved[address], address).toMatchObject({ t: cell.t, v: cell.v });
      }
      expect(saved.G1).toMatchObject({ t: "n", v: firstTarget });
    }
  });
}
