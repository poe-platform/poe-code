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

// Inputs and expected text reduced from the Apache-2.0 Excel reference, D3:D15:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/TEXT/T_VALUE_VALUETOTEXT.xlsx
it.each(["2006", "2008"] as const)("round trips cache-free VALUETOTEXT formulas in XLSX %s", async version => {
  const inputs = ['123', 123, 'qwerty', true, null, '1e-5', '12€', 1.2345,
    0.000000007123456, null, 4200, null, '2/3/2023'];
  const expected = ['123', '123', 'qwerty', 'TRUE', '#DIV/0!', '1e-5', '12€', '1.2345',
    '0.000000007123456', '', '4200', '', '2/3/2023'];
  const sheet = utils.aoa_to_sheet(inputs.map(value => [value]));
  sheet.A5 = { t: "n", f: "1/0" };
  const formulas: [string, string, string | number | boolean][] = expected.map((value, row) =>
    [`_xlfn.VALUETOTEXT(A${row + 1})`, "s", value]);
  formulas.push(
    ['_xlfn.VALUETOTEXT(12.56)', 's', '12.56'],
    ['_xlfn.VALUETOTEXT("hello")', 's', 'hello'],
    ['_xlfn.VALUETOTEXT("hello",1)', 's', '"hello"'],
    ['_xlfn.VALUETOTEXT(TRUE)', 's', 'TRUE'],
    ['_xlfn.VALUETOTEXT(1/0)', 's', '#DIV/0!'],
    ['_xlfn.VALUETOTEXT(12,2)', 'e', 15],
    ['_xlfn.VALUETOTEXT("a""b",1)', 's', '"a""b"'],
    ['ISERROR(B5)', 'b', false], ['ISTEXT(B5)', 'b', true], ['A5', 'e', 7]
  );
  formulas.forEach(([f], row) => { sheet[`B${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:B${formulas.length}`;
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula)).toHaveLength(formulas.length + 1);
  for (let pass = 0; pass < 2; pass++) {
    for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) {
      expect(cell.value).toEqual({ kind: "blank" });
      expect(cell.cachedResult).toBeUndefined();
    }
    const original = structuredClone(book);
    const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(original);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    formulas.forEach(([f, t, v], row) => { expect(saved[`B${row + 1}`]).toMatchObject({ f, t, v }); });
    expect(saved.A5).toMatchObject({ f: "1/0", t: "e", v: 7 });
    inputs.forEach((value, row) => {
      if (value !== null) expect(saved[`A${row + 1}`]).toMatchObject({ t: sheet[`A${row + 1}`]!.t, v: value });
    });
    book = await readXlsx(bytes, context);
    // Remove every result before recalculating the exported formulas again.
    book = { ...book, sheets: book.sheets.map(s => ({ ...s, cells: s.cells.map(cell => {
      if (!cell.formula) return cell;
      expect(cell.cachedResult).toEqual(cell.value);
      const { cachedResult: ignoredCache, ...uncached } = cell;
      return { ...uncached, value: { kind: "blank" as const }, formulaDirty: true };
    }) })) };
  }
});
