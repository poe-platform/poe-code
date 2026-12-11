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

// Numeric expectations independently cached by Excel in IronCalc's Apache-2.0
// cbb40012a4e3a69a989058ce0e24e17438668522 TEXT/ENCODEURL.xlsx, B28:B34.
const cases = [
  ["1e-7", "0.0000001"], ["1/3", "0.333333333333333"],
  ["-1e-7", "-0.0000001"], ["-1/3", "-0.333333333333333"],
  ["123", "123"], ["3.14", "3.14"], ["-5", "-5"], ["0", "0"],
  ["100000000000000000000", "1E%2B20"], ['"1E-07"', "1E-07"],
  ['"0.3333333333333333"', "0.3333333333333333"], ['"a b"', "a%20b"],
  ['"a b/é"', "a%20b%2F%C3%A9"], ["TRUE", "TRUE"], ['""', ""]
] as const;

it.each(cases)("encodes numeric and text input distinctly: %s", (argument, value) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=ENCODEURL(${argument})`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "string", value });
});

it.each(["2006", "2008"] as const)("preserves standard formulas, typed caches and numeric inputs in XLSX %s", async version => {
  const sheet = utils.aoa_to_sheet([[1e-7], [1 / 3], ["1E-07"], ["a b"]]);
  sheet.A5 = { t: "n", f: "1/3" };
  const formulas = [
    ...cases.map(([argument, value]) => [`_xlfn.ENCODEURL(${argument})`, value]),
    ...["0.0000001", "0.333333333333333", "1E-07", "a%20b", "0.333333333333333"]
      .map((value, row) => [`_xlfn.ENCODEURL(A${row + 1})`, value])
  ];
  formulas.forEach(([f], row) => { sheet[`B${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:B${formulas.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).every(cell => cell.value.kind === "blank")).toBe(true);
  for (let pass = 0; pass < 2; pass++) {
    const before = structuredClone(book);
    const calculated = recalculateWorkbook(book, context, true);
    expect(book).toEqual(before);
    const bytes = await createXlsxWriter(version)(calculated, [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    formulas.forEach(([f, v], row) => expect(saved[`B${row + 1}`]).toMatchObject({ f, t: "s", v }));
    for (const address of ["A1", "A2", "A3", "A4"]) {
      expect(saved[address]).toMatchObject({ t: sheet[address]!.t, v: sheet[address]!.v });
    }
    expect(saved.A5).toMatchObject({ f: "1/3", t: "n", v: 1 / 3 });
    book = await readXlsx(bytes, context);
  }
});

it("propagates input errors", () => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: "=ENCODEURL(1/0)", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#DIV/0!" });
});
