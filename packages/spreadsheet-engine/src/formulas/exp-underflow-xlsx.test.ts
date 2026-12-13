import { readFile } from "node:fs/promises";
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

// See fixtures/exp-NOTICE.md for the Excel-saved oracle and the separately
// documented underflow contract. The reduced fixture's expectations are derived.
it.each(["exp-excel.xlsx", "exp-zero-branch.xlsx"])("recalculates and reopens %s with live formulas and typed caches", async fixture => {
  const input = await readFile(new URL(`./fixtures/${fixture}`, import.meta.url));
  const original = read(input, { sheetStubs: true });
  let book = await readXlsx(input, context);
  const sheetName = book.sheets[0]!.name;
  const expected = fixture === "exp-excel.xlsx" ? { B44: { t: "n", v: 0 } } : {
    B1: { t: "n", v: 0 }, B2: { t: "n", v: 7 }, B3: { t: "n", v: 2 },
    B4: { t: "n", v: 0 }, B5: { t: "n", v: 1 }, B6: { t: "e", v: 36 }
  };
  if (fixture === "exp-excel.xlsx") {
    expect(original.Sheets[sheetName]!.A44).toMatchObject({ t: "n", v: -745 });
    expect(original.Sheets[sheetName]!.B44).toMatchObject({ f: "EXP(A44)", t: "n", v: 0 });
  }
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes).Sheets[sheetName]!;
    book = await readXlsx(bytes, context);
    for (const [address, cell] of Object.entries(original.Sheets[sheetName]!)) {
      if (address.startsWith("!")) continue;
      if (cell.f) expect(saved[address]!.f, address).toBe(cell.f);
      else if (cell.t !== "z") expect(saved[address], address).toMatchObject({ t: cell.t, v: cell.v });
    }
    for (const [address, cell] of Object.entries(expected)) {
      expect(saved[address], address).toMatchObject(cell);
      const { r: row, c: column } = utils.decode_cell(address);
      const value = cell.t === "e" ? { kind: "error", value: "#NUM!" } : { kind: "number", value: cell.v };
      expect(book.sheets[0]!.cells.find(candidate => candidate.row === row && candidate.column === column))
        .toMatchObject({ value, cachedResult: value, formulaDirty: false });
    }
  }
});

it("applies the documented Excel EXP normal boundary without flushing other values", async () => {
  // Adjacent binary64 inputs on either side of log(2^-1022). These are contract
  // controls, not results from a live Excel run. Nonzero values retain full precision.
  const cases = [
    ["EXP(-700)", "n", 9.85967654375977e-305],
    ["EXP(-708)", "n", 3.307553003638408e-308],
    ["EXP(-708.3964185322641)", "n", 2.2250738585072626e-308],
    ["EXP(-708.3964185322642)", "n", 0],
    ["EXP(-709)", "n", 0], ["EXP(-740)", "n", 0], ["EXP(-745)", "n", 0],
    ["EXP(-746)", "n", 0], ["EXP(-1000)", "n", 0],
    ["EXP(0)", "n", 1], ["EXP(1)", "n", 2.718281828459045],
    ["EXP(709)", "n", 8.218407461554972e307], ["EXP(710)", "e", 36],
    ["1/EXP(-745)", "e", 7], ["EXP(1/0)", "e", 7], ['EXP("bad")', "e", 15],
    ['EXP("-745")', "n", 0], ["EXP(TRUE)", "n", 2.718281828459045],
    ["_xlfngnumeric.EXP(-745)", "n", Number.MIN_VALUE],
    ["ABS(A1)", "n", Number.MIN_VALUE], ["A1*2", "n", 2 * Number.MIN_VALUE]
  ] as const;
  const sheet = utils.aoa_to_sheet([[Number.MIN_VALUE]]);
  cases.forEach(([f], row) => { sheet[`B${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (let pass = 0; pass < 2; pass++) {
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    cases.forEach(([f, t, v], row) => { expect(saved[`B${row + 1}`], f).toMatchObject({ f, t, v }); });
    expect(saved.A1).toMatchObject({ t: "n", v: Number.MIN_VALUE });
    book = await readXlsx(bytes, context);
  }
});

it("preserves native EXP subnormals and downstream behavior", () => {
  const formulas = ["=EXP(-745)", "=IF(A1=0,7,8)", "=ERROR.TYPE(1/A1)"];
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Native", cells:
    formulas.map((formula, row) => ({ row, column: 0, formula, value: { kind: "blank" as const } }))
  }] }, context, true);
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual([
    { kind: "number", value: Number.MIN_VALUE }, { kind: "number", value: 8 }, { kind: "number", value: 6 }
  ]);
});
