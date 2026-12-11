import { expect, it } from "vitest";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([-1, -2])("rejects RATE guess %s as VALUE", guess => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Loan", cells: [
    { row: 0, column: 0, formula: `=RATE(48,-200,8000,0,0,${guess})`, value: { kind: "blank" } },
    { row: 0, column: 1, formula: "=ERROR.TYPE(A1)", value: { kind: "blank" } },
    { row: 0, column: 2, formula: '=IFERROR(A1,"invalid guess")', value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "error", value: "#VALUE!" }, { kind: "number", value: 3 },
    { kind: "string", value: "invalid guess" }
  ]);
});

it.each(["", ",0", ",0.1"])("preserves valid RATE guesses %s", guess => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Loan", cells: [
    { row: 0, column: 0, formula: `=RATE(48,-200,8000,0,0${guess})`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(.007701472488202, 12) });
});

it("round trips uncached RATE formulas with typed errors and unchanged inputs", async () => {
  // Excel reference: IronCalc cbb40012, calc_tests/FINANCIAL/RATE_guess.xlsx, G15/G16.
  const sheet = utils.aoa_to_sheet([
    [48, -200, 8000, 0, 0, -1], [48, -200, 8000, 0, 0, -2],
    [48, -200, 8000, 0, 0, 0], [48, -200, 8000, 0, 0, .1],
    [48, -200, 8000, 0, 0]
  ]);
  for (let row = 1; row <= 5; row++) {
    sheet[`G${row}`] = { t: "n", f: `RATE(A${row},B${row},C${row},D${row},E${row}${row === 5 ? "" : `,F${row}`})` };
    sheet[`H${row}`] = { t: "n", f: `IFERROR(ERROR.TYPE(G${row}),0)` };
    sheet[`I${row}`] = { t: "n", f: `IFERROR(G${row},"invalid guess")` };
  }
  sheet["!ref"] = "A1:I5";
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Loan");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const original = structuredClone(book);
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  expect(book).toEqual(original);
  const saved = read(bytes).Sheets.Loan!;
  for (let row = 1; row <= 5; row++) {
    for (const column of ["A", "B", "C", "D", "E", "F"]) {
      const input = sheet[`${column}${row}`];
      if (input) expect(saved[`${column}${row}`]).toMatchObject({ t: input.t, v: input.v });
    }
    for (const column of ["G", "H", "I"]) expect(saved[`${column}${row}`]!.f).toBe(sheet[`${column}${row}`]!.f);
    expect(saved[`G${row}`]).toMatchObject(row <= 2
      ? { t: "e", v: 15, w: "#VALUE!" }
      : { t: "n", v: expect.closeTo(.007701472488202, 12) });
    expect(saved[`H${row}`]).toMatchObject({ t: "n", v: row <= 2 ? 3 : 0 });
    expect(saved[`I${row}`]).toMatchObject(row <= 2
      ? { t: "s", v: "invalid guess" }
      : { t: "n", v: expect.closeTo(.007701472488202, 12) });
  }
  const reloaded = await readXlsx(bytes, context);
  for (const cell of calculated.sheets[0]!.cells) {
    const restored = reloaded.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    expect(restored.value).toEqual(cell.value);
    expect(restored.formula).toBe(cell.formula);
  }
  expect(recalculateWorkbook(reloaded, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(reloaded.sheets[0]!.cells.map(cell => cell.value));
});
