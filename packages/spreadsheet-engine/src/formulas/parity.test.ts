import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each(["ISODD", "ISEVEN"])("%s validates text before computing parity", name => {
  const cases: [string, CellValue][] = [
    ...["abc", "Hey", "", "3suffix", "+", "1e"].map(text =>
      [JSON.stringify(text), { kind: "error", value: "#VALUE!" }] as [string, CellValue]),
    ...([
      ["5", true], ["2.9", false], ["-3", true], ["0", false],
      ["-2.9", false], [" 5 ", true], ["5e0", true]
    ] as const).map(([text, odd]) =>
      [JSON.stringify(text), { kind: "boolean", value: name === "ISODD" ? odd : !odd }] as [string, CellValue]),
    ["1/0", { kind: "error", value: "#DIV/0!" }],
    ["NA()", { kind: "error", value: "#N/A" }]
  ];
  for (const [argument, expected] of cases) {
    const book: Workbook = { sheets: [{ id: "s", name: "Data", cells: [
      { row: 0, column: 0, formula: `=${argument}`, value: { kind: "blank" } },
      { row: 0, column: 1, formula: `=${name}(${argument})`, value: { kind: "blank" } },
      { row: 0, column: 2, formula: `=${name}(A1)`, value: { kind: "blank" } }
    ] }] };
    const original = structuredClone(book);
    const result = recalculateWorkbook(book, context, true);
    for (const cell of result.sheets[0]!.cells.slice(1)) expect(cell.value, cell.formula).toEqual(expected);
    expect(book).toEqual(original);
  }
});

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// INFORMATION/ISREF_ISFORMULA_ISODD_ISEVEN.xlsx, ISODD_ISEVEN!B23/C23.
it("recalculates XLSX parity errors and numeric text while preserving inputs and live formulas", async () => {
  const cases = [
    ["abc", "e", 15, 15], ["Hey", "e", 15, 15],
    ["5", "b", true, false], ["2.9", "b", false, true], ["-3", "b", true, false]
  ] as const;
  const sheet = utils.aoa_to_sheet(cases.map(([text]) => [text]));
  for (let row = 1; row <= cases.length; row++) {
    sheet[`B${row}`] = { t: "n", f: `ISODD(A${row})` };
    sheet[`C${row}`] = { t: "n", f: `ISEVEN(A${row})` };
  }
  sheet.A6 = { t: "e", v: 7 };
  sheet.B6 = { t: "n", f: "ISODD(A6)" };
  sheet.C6 = { t: "n", f: "ISEVEN(A6)" };
  sheet.B7 = { t: "n", f: 'ISODD("abc")' };
  sheet.C7 = { t: "n", f: 'ISEVEN("abc")' };
  sheet["!ref"] = "A1:C7";
  const workbook = utils.book_new(); utils.book_append_sheet(workbook, sheet, "Data");
  const input = new Uint8Array(write(workbook, { type: "buffer", bookType: "xlsx", ignoreEC: false }));
  const original = input.slice();
  const book = await readXlsx(input, context);
  const before = structuredClone(book);
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = read(output).Sheets.Data!;
  for (const [index, [text, type, odd, even]] of cases.entries()) {
    const row = index + 1;
    expect(saved[`A${row}`]).toMatchObject({ t: "s", v: text });
    expect(saved[`B${row}`]).toMatchObject({ t: type, v: odd, f: `ISODD(A${row})` });
    expect(saved[`C${row}`]).toMatchObject({ t: type, v: even, f: `ISEVEN(A${row})` });
  }
  expect(saved.A6).toMatchObject({ t: "e", v: 7 });
  for (const address of ["B6", "C6", "B7", "C7"])
    expect(saved[address]).toMatchObject({ t: "e", v: address.endsWith("6") ? 7 : 15, f: sheet[address]!.f });
  expect(book).toEqual(before);
  expect(input).toEqual(original);
});
