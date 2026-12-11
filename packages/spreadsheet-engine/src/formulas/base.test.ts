import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ["BASE(-1,2)", "error", "#NUM!"],
  ["BASE(-0.5,2)", "error", "#NUM!"],
  ['BASE("-0.5",2)', "error", "#NUM!"],
  ["BASE(4503599627370496,16)", "string", "10000000000000"],
  ["BASE(4503599627370497,16)", "string", "10000000000001"],
  ["BASE(9007199254740991,16)", "string", "1FFFFFFFFFFFFF"],
  ['BASE("9007199254740991",16)', "string", "1FFFFFFFFFFFFF"],
  ["BASE(9007199254740992,16)", "error", "#NUM!"],
  ["BASE(255,16)", "string", "FF"],
  ["BASE(0,2)", "string", "0"],
  ["BASE(0.5,2)", "string", "0"],
  ["BASE(15.9,16)", "string", "F"],
  ["BASE(255,16,4)", "string", "00FF"],
  ["BASE(9007199254740991,16,15)", "string", "01FFFFFFFFFFFFF"],
  ["DEC2BIN(-1)", "string", "1111111111"],
  ["DEC2HEX(-1)", "string", "FFFFFFFFFF"],
  ["DEC2OCT(-1)", "string", "7777777777"]
] as const)("evaluates %s", (expression, kind, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${expression}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind, value });
});

it("recalculates uncached BASE formulas without changing formulas or input types", async () => {
  const input = await readFile(new URL("./fixtures/base.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(5);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(output).Sheets.Checks!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const address of ["C2", "C3", "C5"]) expect(after[address]).toMatchObject({ t: "e", v: 36 });
  expect(after.C4).toMatchObject({ t: "s", v: "1FFFFFFFFFFFFF" });
  expect(after.C6).toMatchObject({ t: "s", v: "FF" });
});
