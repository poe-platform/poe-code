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

// Excel caches #VALUE! for the first four expressions in CELL!B34:B37:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/INFORMATION/CELL.xlsx
const cases = [
  ['CELL("hello")', { kind: "error", value: "#VALUE!" }],
  ['CELL(TRUE)', { kind: "error", value: "#VALUE!" }],
  ['CELL(2)', { kind: "error", value: "#VALUE!" }],
  ['CELL("")', { kind: "error", value: "#VALUE!" }],
  ['CELL("hello",A2)', { kind: "error", value: "#VALUE!" }],
  ['CELL("row",A2)', { kind: "number", value: 2 }],
  ['IFNA(CELL("hello"),99)', { kind: "error", value: "#VALUE!" }],
  ['IFERROR(CELL("hello"),99)', { kind: "number", value: 99 }]
] as const;

it("retains CELL formulas and error caches through XLSX 2008 recalculation", async () => {
  const source = utils.book_new();
  const sheet = utils.aoa_to_sheet([["Input"], [42]]);
  cases.forEach(([f], row) => { sheet[`B${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:B${cases.length}`;
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(cases.map(() => ({ kind: "blank" })));

  for (let pass = 0; pass < 2; pass++) {
    const calculated = recalculateWorkbook(book, context, true);
    expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual(cases.map(([, value]) => value));
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    for (const [row, [f, value]] of cases.entries()) {
      expect(saved[`B${row + 1}`]).toMatchObject({ f: f.startsWith("IFNA(") ? "_xlfn." + f : f,
        t: value.kind === "error" ? "e" : "n", v: value.kind === "error" ? 15 : value.value });
    }
    expect(saved.A2).toMatchObject({ t: "n", v: 42 });
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.cells.filter(cell => cell.formula))
      .toMatchObject(cases.map(([, value]) => ({ value, cachedResult: value, formulaDirty: false })));
  }
});
