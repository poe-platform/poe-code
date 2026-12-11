import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
const cases = [
  ["LOG(100,)", "#NUM!"],
  ["LOG(100)", 2],
  ["LOG(100,A7)", "#NUM!"],
  ["LOG(100,0)", "#NUM!"],
  ["LOG(100,10)", 2],
  ["LOG10(100)", 2],
  ["LOG(A49,)", "#NUM!"],
  ["LOG(8,2)", 3],
  ["LOG(100,-2)", "#NUM!"],
  ["LOG(100,1/0)", "#DIV/0!"],
  ['LOG(100,"bad")', "#VALUE!"]
] as const;

it.each(cases)("distinguishes an absent LOG base from an explicit empty base: %s", (formula, expected) => {
  const calculated = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 1, formula: `=${formula}`, value: { kind: "blank" } },
    { row: 48, column: 0, value: { kind: "number", value: 100 } }
  ] }] }, context, true);
  expect(calculated.sheets[0]!.cells[0]!.value).toEqual({
    kind: typeof expected === "number" ? "number" : "error", value: expected
  });
});

it.each(["2006", "2008"] as const)("preserves LOG formulas, inputs and recalculated XLSX cache types (%s)", async version => {
  // IronCalc LOG_LOG10_LN!C49 independently caches LOG(A49,) as #NUM! for A49=100.
  const sheet = utils.aoa_to_sheet([["LOG inputs"]]);
  sheet.A49 = { t: "n", v: 100 };
  cases.forEach(([formula], row) => { sheet[`B${row + 1}`] = { t: "n", f: formula }; });
  sheet["!ref"] = "A1:B49";
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(cases.map(() => ({ kind: "blank" })));

  for (let pass = 0; pass < 2; pass++) {
    const before = structuredClone(book);
    const calculated = recalculateWorkbook(book, context, true);
    expect(book).toEqual(before);
    const bytes = await createXlsxWriter(version)(calculated, [], context);
    const output = read(bytes).Sheets.Checks!;
    expect(output.A1).toMatchObject({ t: "s", v: "LOG inputs" });
    expect(output.A49).toMatchObject({ t: "n", v: 100 });
    expect(output.A7).toBeUndefined();
    cases.forEach(([formula, expected], row) => {
      expect(output[`B${row + 1}`]).toMatchObject(typeof expected === "number"
        ? { f: formula, t: "n", v: expected }
        : { f: formula, t: "e", w: expected });
    });
    book = await readXlsx(bytes, context);
    cases.forEach(([, expected], row) => {
      expect(book.sheets[0]!.cells.find(cell => cell.column === 1 && cell.row === row))
        .toMatchObject({ formulaDirty: false, cachedResult: {
          kind: typeof expected === "number" ? "number" : "error", value: expected
        } });
    });
  }
});
