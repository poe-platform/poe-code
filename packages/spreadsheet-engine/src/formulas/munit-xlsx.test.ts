import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel caches #VALUE! for G26=MUNIT(-1) and G27=MUNIT(0.2), and 1 for G29=MUNIT(1.7).
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/MUNIT_MDETERM_MINVERSE.xlsx
it("saves corrected MUNIT errors, dependent caches and identity matrices while retaining XLSX inputs and formulas", async () => {
  const context: CapabilityContext = {
    own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const dimensions = [-1, 0.2, 0, 1, 1.7];
  const sheet = utils.aoa_to_sheet(dimensions.map(dimension => [dimension]));
  for (let row = 1; row <= dimensions.length; row++) {
    sheet[`B${row}`] = { t: "n", v: 99, f: `MUNIT(A${row})` };
    sheet[`C${row}`] = { t: "n", v: 99, f: `IFERROR(ERROR.TYPE(B${row}),0)` };
    sheet[`D${row}`] = { t: "n", v: 99, f: `IFERROR(B${row},"invalid dimension")` };
  }
  sheet["!ref"] = "A1:G5";
  utils.sheet_set_array_formula(sheet, "F1:G2", "MUNIT(2.9)");
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const book = await readXlsx(input, context);
  const original = structuredClone(book);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.F) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (let row = 1; row <= dimensions.length; row++) {
    const invalid = row <= 3;
    expect(after[`B${row}`]).toMatchObject({ t: invalid ? "e" : "n", v: invalid ? 15 : 1 });
    expect(after[`C${row}`]).toMatchObject({ t: "n", v: invalid ? 3 : 0 });
    expect(after[`D${row}`]).toMatchObject({ t: invalid ? "s" : "n", v: invalid ? "invalid dimension" : 1 });
  }
  expect(after.F1).toMatchObject({ f: "MUNIT(2.9)", F: "F1:G2", t: "n", v: 1 });
  expect(after.G1).toMatchObject({ t: "n", v: 0 });
  expect(after.F2).toMatchObject({ t: "n", v: 0 });
  expect(after.G2).toMatchObject({ t: "n", v: 1 });
});
