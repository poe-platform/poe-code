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
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] };
  return recalculateWorkbook(book, supplied, true).sheets[0]!.cells[0]!.value;
}

// Missing-delimiter oracle: saved Excel G28:I31 in text-boundary-excel.xlsx.
// Physical delimiters add one occurrence before the single terminal boundary.
describe.each(["EXCEL.TEXTBEFORE", "EXCEL.TEXTAFTER"])("%s terminal boundary", name => {
  const after = name.endsWith("TEXTAFTER");
  it.each([
    ["abc", "x", 1, "abc", ""], ["abc", "x", 2, "missing", "missing"],
    ["abc", "x", -1, "", "abc"], ["abc", "x", -2, "missing", "missing"],
    ["a|b", "|", 1, "a", "b"], ["a|b", "|", -1, "a", "b"],
    ["a|b", "|", 2, "a|b", ""], ["a|b", "|", 3, "missing", "missing"],
    ["a|b", "|", -2, "", "a|b"], ["a|b", "|", -3, "missing", "missing"],
    ["a|b|c", "|", 3, "a|b|c", ""], ["a|b|c", "|", 4, "missing", "missing"],
    ["a|b|c", "|", -3, "", "a|b|c"], ["a|b|c", "|", -4, "missing", "missing"]
  ] as const)("counts one boundary for %s / %s occurrence %s", (source, delimiter, instance, beforeValue, afterValue) => {
    expect(calculate(`=${name}("${source}","${delimiter}",${instance},0,1,"missing")`))
      .toEqual({ kind: "string", value: after ? afterValue : beforeValue });
  });

  it("evaluates a typed fallback only beyond the boundary", () => {
    const next = vi.fn(() => 0.25), supplied = { ...context, random: { next } };
    expect(calculate(`=${name}("a|b","|",2,0,1,RAND())`, supplied))
      .toEqual({ kind: "string", value: after ? "" : "a|b" });
    expect(next).not.toHaveBeenCalled();
    expect(calculate(`=${name}("a|b","|",3,0,1,RAND())`, supplied))
      .toEqual({ kind: "number", value: 0.25 });
    expect(next).toHaveBeenCalledTimes(1);
    expect(calculate(`=${name}("abc","x",-2,0,1,1/0)`)).toEqual({ kind: "error", value: "#DIV/0!" });
    expect(calculate(`=${name}("abc","x",2,0,1)`)).toEqual({ kind: "error", value: "#N/A" });
  });
});

// Native Gnumeric returns the boundary for any out-of-range occurrence.
it.each([
  ['TEXTBEFORE("a|b","|",3,0,1,1/0)', "a|b"],
  ['TEXTAFTER("a|b","|",-3,0,1,1/0)', "a|b"],
  ['TEXTBEFORE("a|b","|",-3,0,1,1/0)', ""],
  ['TEXTAFTER("a|b","|",3,0,1,1/0)', ""],
  ['TEXTAFTER("a|b","|",-2.2,0,1,1/0)', "a|b"],
  ['EXCEL.TEXTAFTER("a|b","|",-2.2,0,1,"missing")', "missing"],
  ['EXCEL.TEXTAFTER("abc","",100,0,1,1/0)', "abc"],
  ['EXCEL.TEXTBEFORE("abc","",-100,0,1,1/0)', "abc"],
  ['EXCEL.TEXTAFTER("","",100,0,1,1/0)', ""],
  ['EXCEL.TEXTBEFORE("","",-100,0,1,1/0)', ""]
])("preserves native and empty-delimiter conventions for %s", (formula, expected) => {
  expect(calculate(`=${formula}`)).toEqual({ kind: "string", value: expected });
});

it("keeps cancellation and work limits on delimiter searches", () => {
  const formula = '=EXCEL.TEXTBEFORE("a|b|c","|",4,0,1,"missing")';
  expect(() => calculate(formula, { ...context, signal: AbortSignal.abort(new Error("cancelled")) }))
    .toThrow("cancelled");
  expect(() => calculate(formula, { ...context, limits: { ...context.limits, workbookWork: 1 } }))
    .toThrow(/limit/);
});

it.each([
  ["text-terminal-boundary.xlsx", {
    B2: "abc", B3: "", B4: "missing", B5: "missing", B6: "", B7: "abc", B8: "missing", B9: "missing",
    B10: "a|b", B11: "", B12: "missing", B13: "missing", B14: "", B15: "a|b", B16: "missing", B17: "missing"
  }],
  ["text-boundary-excel.xlsx", {
    G28: "", I28: "123 the 456 the 891", G29: "123 the 456 the 891", I29: "",
    G30: "Failed", I30: "Failed", G31: "Failed", I31: "Failed"
  }]
] as const)("recalculates %s with exact caches and live formulas", async (fixture, expected) => {
  const input = await readFile(new URL(`./fixtures/${fixture}`, import.meta.url));
  const source = read(input, { sheetStubs: true });
  const before = source.Sheets[source.SheetNames[0]!]!;
  const book = await readXlsx(input, context);
  const original = structuredClone(book);
  const calculated = recalculateWorkbook(book, context, true);
  expect(book).toEqual(original);
  const output = await createXlsxWriter("2008")(calculated, [], context);
  const saved = read(output).Sheets[book.sheets[0]!.name]!;
  for (const [address, value] of Object.entries(expected)) {
    expect(saved[address], address).toMatchObject({ t: "s", v: value, f: expect.any(String) });
  }
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) {
      if (fixture === "text-terminal-boundary.xlsx") expect(saved[address]!.f, address).toBe(cell.f);
    } else if (cell.v !== undefined) expect(saved[address], address).toMatchObject({ t: cell.t, v: cell.v });
  }
  expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula))
    .toEqual(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula));
  const restored = await readXlsx(output, context);
  for (const cell of calculated.sheets[0]!.cells.filter(cell => cell.formula)) {
    expect(restored.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
      .toMatchObject({ formula: cell.formula, value: cell.value, cachedResult: cell.value, formulaDirty: false });
  }
  if (fixture === "text-boundary-excel.xlsx") {
    // The formerly missing second match becomes the boundary, then a physical match.
    let updated = restored;
    for (const [text, after, before] of [
      ["one Hello two", "", "one Hello two"],
      ["one Hello two Hello three", " three", "one Hello two "]
    ] as const) {
      updated = setCellText(updated, { sheet: updated.sheets[0]!.id,
        startRow: 29, endRow: 29, startColumn: 0, endColumn: 0 }, text, context);
      updated = recalculateWorkbook(updated, context);
      const changed = read(await createXlsxWriter("2008")(updated, [], context)).Sheets[book.sheets[0]!.name]!;
      expect(changed.G30).toMatchObject({ t: "s", v: after, f: saved.G30!.f });
      expect(changed.I30).toMatchObject({ t: "s", v: before, f: saved.I30!.f });
    }
  }
});
