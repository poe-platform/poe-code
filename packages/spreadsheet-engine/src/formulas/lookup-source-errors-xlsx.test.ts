import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it.each<[string, string, number[][]]>([
  ["vertical vector", "A1:A3,B1:B3", [[1, 10], [2, 20], [3, 30]]],
  ["horizontal vector", "A1:C1,A2:C2", [[1, 2, 3], [10, 20, 30]]],
  ["vertical array", "A1:B3", [[1, 10], [2, 20], [3, 30]]],
  ["horizontal array", "A1:C2", [[1, 2, 3], [10, 20, 30]]]
])("preserves LOOKUP source errors, live formulas, and XLSX types: %s", async (_name, area, values) => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  // Independently cached #DIV/0! in LOOKUP!D15, referencing C15 = 1/0:
  // https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/simple_functions.xlsx
  const cases = [
    ["1/0", "e", 7], ["SQRT(-1)", "e", 36], ['VALUE("bad")', "e", 15],
    ["NA()", "e", 42], ["2", "n", 20], ["0", "e", 42], ['"#DIV/0!"', "e", 42]
  ] as const;
  const sheet = utils.aoa_to_sheet(values);
  for (const [index, [key]] of cases.entries()) {
    const row = index + 1;
    sheet[`D${row}`] = { t: "n", f: key };
    sheet[`E${row}`] = { t: "n", f: `LOOKUP(D${row},${area})` };
    sheet[`F${row}`] = { t: "n", f: `LOOKUP(${key},${area})` };
    sheet[`G${row}`] = { t: "n", f: `IFNA(E${row},"Missing")` };
    sheet[`H${row}`] = { t: "n", f: `IFNA(F${row},"Missing")` };
  }
  sheet.J1 = { t: "s", v: "#DIV/0!" };
  sheet.J2 = { t: "s", v: "z" };
  sheet.K1 = { t: "n", v: 10 };
  sheet.K2 = { t: "n", v: 20 };
  sheet.L1 = { t: "n", f: 'LOOKUP("#DIV/0!",J1:J2,K1:K2)' };
  sheet["!ref"] = `A1:L${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(cases.length * 5 + 1);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const original = structuredClone(book);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  let current = book;
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(current, context, true), [], context);
    const saved = read(output).Sheets.Checks!;
    for (const [index, [, t, v]] of cases.entries()) {
      const row = index + 1;
      for (const column of ["E", "F"]) expect(saved[`${column}${row}`]).toMatchObject({ t, v });
      for (const column of ["G", "H"]) expect(saved[`${column}${row}`]).toMatchObject(
        t === "e" && v === 42 ? { t: "s", v: "Missing" } : { t, v }
      );
    }
    expect(saved.D7).toMatchObject({ t: "s", v: "#DIV/0!" });
    expect(saved.L1).toMatchObject({ t: "n", v: 10 });
    for (const [address, cell] of Object.entries(before)) {
      if (address.startsWith("!")) continue;
      if (cell.f) expect(saved[address]!.f).toBe(cell.f);
      else expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    current = await readXlsx(output, context);
  }
  expect(book).toEqual(original);
});
