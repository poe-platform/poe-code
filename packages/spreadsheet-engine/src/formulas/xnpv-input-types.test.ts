import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each<{ payment: CellValue; expected: number | string }>([
  { payment: { kind: "string", value: "hello" }, expected: "#NUM!" },
  { payment: { kind: "string", value: "0" }, expected: "#NUM!" },
  { payment: { kind: "boolean", value: true }, expected: "#NUM!" },
  { payment: { kind: "boolean", value: false }, expected: "#NUM!" },
  { payment: { kind: "blank" }, expected: "#NUM!" },
  { payment: { kind: "number", value: 0 }, expected: 0 },
  { payment: { kind: "error", value: "#DIV/0!" }, expected: "#DIV/0!" }
])("classifies a $payment cashflow with a retained date", ({ payment, expected }) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Flows", cells: [
    { row: 0, column: 0, value: { kind: "number", value: -100 } },
    { row: 1, column: 0, value: payment },
    { row: 2, column: 0, value: { kind: "number", value: 110 } },
    ...[1, 100, 366].map((value, row) => ({ row, column: 1, value: { kind: "number" as const, value } })),
    { row: 0, column: 2, formula: "=XNPV(.1,A1:A3,B1:B3)", value: { kind: "blank" } },
    { row: 0, column: 3, formula: "=XIRR(A1:A3,B1:B3)", value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells.find(cell => cell.column === 2)!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 10) } : { kind: "error", value: expected });
  if (payment.kind === "boolean" || payment.kind === "string" && payment.value === "hello") {
    expect(book.sheets[0]!.cells.find(cell => cell.column === 3)!.value).toEqual({ kind: "error", value: "#VALUE!" });
  }
});

it.each(["TRUE", '"hello"'])("retains VALUE errors for a %s cashflow in a literal array", payment => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Flows", cells: [
    { row: 0, column: 0, formula: `=XNPV(.1,{-100;${payment};110},{1;100;366})`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#VALUE!" });
});

// Reduced uncached rows from IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/FINANCIAL/XNPV.xlsx, Sheet1!Q8:Q9 and numeric control Q2.
it("saves Excel-compatible XNPV errors and numeric caches without changing formulas or input types", async () => {
  const input = await readFile(new URL("./fixtures/xnpv-input-types.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(3);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets[book.sheets[0]!.name]!;
  const after = read(bytes).Sheets[book.sheets[0]!.name]!;
  expect(before.D2).toMatchObject({ t: "s", v: "hello" });
  expect(before.D3).toMatchObject({ t: "b", v: true });
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.f) continue;
    expect(after[address], address).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const row of [2, 3, 4]) {
    expect(after[`Q${row}`]).toMatchObject({
      f: before[`Q${row}`]!.f,
      t: row === 4 ? "n" : "e",
      v: row === 4 ? expect.closeTo(4.310013415970244, 12) : 36
    });
  }
});
