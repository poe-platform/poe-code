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
  ['=IMARGUMENT("0")', "error", "#DIV/0!"],
  ['=IMARGUMENT(0)', "error", "#DIV/0!"],
  ['=IMARGUMENT("-0-0i")', "error", "#DIV/0!"],
  ['=IMARGUMENT("0+0j")', "error", "#DIV/0!"],
  ['=IMARGUMENT(COMPLEX(0,0))', "error", "#DIV/0!"],
  ['=IMARGUMENT("1")', "number", 0],
  ['=IMARGUMENT("i")', "number", Math.PI / 2],
  ['=IMARGUMENT("-i")', "number", -Math.PI / 2],
  ['=IMARGUMENT("-1")', "number", Math.PI],
  ['=IMARGUMENT("1+i")', "number", Math.PI / 4],
  ['=IMARGUMENT("1e-300i")', "number", Math.PI / 2],
  ['=IMARGUMENT(NA())', "error", "#N/A"],
  ['=IMARGUMENT(1/0)', "error", "#DIV/0!"],
  ['=IMARGUMENT("bad")', "error", "#NUM!"]
] as const)("calculates %s", (formula, kind, value) => {
  const book = { sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" as const } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual({ kind, value });
});

it("saves zero-argument errors and dependent caches while preserving XLSX formulas and text inputs", async () => {
  const input = await readFile(new URL("./fixtures/imargument-zero.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const sheet = book.sheets[0]!;
  expect(sheet.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(Array.from({ length: 3 }, () => ({ kind: "blank" })));
  // Excel reference: IronCalc COMPLEXs.xlsx Sheet1!H22 = IMARGUMENT(D22),
  // where D22 = COMPLEX(0,0), caches #DIV/0!.
  const extended = { ...book, sheets: [{ ...sheet, cells: [...sheet.cells,
    ...['=COMPLEX(0,0)', '=IMARGUMENT(C1)', '=D1+1', '=IFERROR(D1,42)']
      .map((formula, index) => ({ row: 0, column: index + 2, formula, value: { kind: "blank" as const } }))
  ] }] };
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(extended, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets[sheet.name]!;
  const after = read(bytes).Sheets[sheet.name]!;
  for (let row = 2; row <= 4; row++) {
    expect(after[`A${row}`]).toMatchObject({ t: "s", v: before[`A${row}`]!.v });
    expect(after[`B${row}`]!.f).toBe(before[`B${row}`]!.f);
  }
  expect(after.B2).toMatchObject({ t: "e", v: 7 }); // #DIV/0!
  expect(after.B3).toMatchObject({ t: "n", v: 0 });
  expect(after.B4).toMatchObject({ t: "n", v: Math.PI / 2 });
  expect(after.C1).toMatchObject({ f: "COMPLEX(0,0)", t: "s", v: "0" });
  expect(after.D1).toMatchObject({ f: "IMARGUMENT(C1)", t: "e", v: 7 });
  expect(after.E1).toMatchObject({ f: "D1+1", t: "e", v: 7 });
  expect(after.F1).toMatchObject({ f: "IFERROR(D1,42)", t: "n", v: 42 });
});
