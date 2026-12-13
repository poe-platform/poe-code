import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import { describe, expect, it, vi } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { setCellText } from "../workbook/updates/index.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function calculate(formula: string, supplied = context): CellValue {
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] };
  return recalculateWorkbook(book, supplied, true).sheets[0]!.cells[0]!.value;
}

describe.each(["TEXTBEFORE", "TEXTAFTER"])("%s delimiter length", name => {
  it.each([
    '"del","deli",1,1,0,"missing"',
    '"hi","Hello Good Morning",1,1,0,"missing"',
    '"del","deli",1',
    '"del","deli",-1,0,1,1/0'
  ])("rejects a longer delimiter before fallback or match_end: %s", args => {
    expect(calculate(`EXCEL.${name}(${args})`)).toEqual({ kind: "error", value: "#VALUE!" });
  });

  it("retains missing, equal-length, empty and native delimiter behavior", () => {
    for (const args of ['"del","x",1,1,0,"missing"', '"del","xyz",1,1,0,"missing"', '"","x",1,0,0,"missing"'])
      expect(calculate(`EXCEL.${name}(${args})`)).toEqual({ kind: "string", value: "missing" });
    expect(calculate(`EXCEL.${name}("del","del",1)`)).toEqual({ kind: "string", value: "" });
    expect(calculate(`EXCEL.${name}("del","deli")`)).toEqual({ kind: "error", value: "#N/A" });
    expect(calculate(`EXCEL.${name}("del","deli",,,,"missing")`)).toEqual({ kind: "string", value: "missing" });
    expect(calculate(`${name}("del","deli",1,1,0,"missing")`)).toEqual({ kind: "string", value: "missing" });
    expect(calculate(`EXCEL.${name}("abc","",100,0,0,1/0)`))
      .toEqual({ kind: "string", value: name === "TEXTAFTER" ? "abc" : "" });
    expect(calculate(`EXCEL.${name}("","",-100,0,0,1/0)`)).toEqual({ kind: "string", value: "" });
  });

  it("does not evaluate fallback for an invalid delimiter", () => {
    const next = vi.fn(() => 0.25), supplied = { ...context, random: { next } };
    expect(calculate(`EXCEL.${name}("del","deli",1,1,0,RAND())`, supplied))
      .toEqual({ kind: "error", value: "#VALUE!" });
    expect(next).not.toHaveBeenCalled();
    expect(calculate(`EXCEL.${name}("del","x",1,1,0,RAND())`, supplied))
      .toEqual({ kind: "number", value: 0.25 });
    expect(next).toHaveBeenCalledTimes(1);
  });
});

// Saved Microsoft Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/TEXT/TEXTBEFORE_TEXTAFTER.xlsx, G19/I19/K19/G20/I20.
// H19/J19/H20/J20 omit instance_num and retain #N/A.
it.each([
  ["text-long-delimiter.xlsx", {
    B2: ["e", 15], B3: ["e", 15], B4: ["e", 15], B5: ["e", 15],
    B6: ["s", "missing"], B7: ["s", "missing"], B8: ["s", ""], B9: ["s", "abc"]
  }],
  ["text-boundary-excel.xlsx", {
    G19: ["e", 15], I19: ["e", 15], K19: ["e", 15], G20: ["e", 15], I20: ["e", 15],
    H19: ["e", 42], J19: ["e", 42], H20: ["e", 42], J20: ["e", 42]
  }]
] as const)("recalculates %s with typed caches and live formulas", async (fixture, expected) => {
  const input = await readFile(new URL(`./fixtures/${fixture}`, import.meta.url));
  const original = read(input, { sheetStubs: true });
  const source = original.Sheets[original.SheetNames[0]!]!;
  const book = await readXlsx(input, context);
  const calculated = recalculateWorkbook(book, context, true);
  const output = await createXlsxWriter("2008")(calculated, [], context);
  const saved = read(output).Sheets[book.sheets[0]!.name]!;
  for (const [address, [t, v]] of Object.entries(expected)) {
    expect(saved[address], address).toMatchObject({ t, v, f: expect.any(String) });
  }
  for (const [address, cell] of Object.entries(source)) {
    if (address.startsWith("!")) continue;
    if (!cell.f && cell.v !== undefined) expect(saved[address], address).toMatchObject({ t: cell.t, v: cell.v });
  }
  expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula))
    .toEqual(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula));
  const restored = await readXlsx(output, context);
  for (const cell of calculated.sheets[0]!.cells.filter(cell => cell.formula)) {
    expect(restored.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
      .toMatchObject({ formula: cell.formula, value: cell.value, cachedResult: cell.value, formulaDirty: false });
  }
  if (fixture === "text-boundary-excel.xlsx") {
    const updated = setCellText(restored, { sheet: restored.sheets[0]!.id,
      startRow: 18, endRow: 18, startColumn: 0, endColumn: 0 }, "one deli two", context);
    const changed = recalculateWorkbook(updated, context);
    const after = read(await createXlsxWriter("2008")(changed, [], context)).Sheets[book.sheets[0]!.name]!;
    expect(after.G19).toMatchObject({ t: "s", v: " two", f: saved.G19!.f });
    expect(after.I19).toMatchObject({ t: "s", v: "one ", f: saved.I19!.f });
    expect(after.K19).toMatchObject({ t: "s", v: " two", f: saved.K19!.f });
  }
});

it("keeps cancellation and caller work limits on invalid-delimiter evaluation", () => {
  const formula = 'EXCEL.TEXTBEFORE("del","deli",1,1,0,"missing")';
  expect(() => calculate(formula, { ...context, signal: AbortSignal.abort() })).toThrow();
  expect(() => calculate(formula, { ...context, limits: { ...context.limits, workbookWork: 1 } }))
    .toThrow(/limit/);
});
