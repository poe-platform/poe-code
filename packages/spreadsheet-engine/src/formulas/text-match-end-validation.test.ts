import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { describe, expect, it, vi } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { setCellText } from "../workbook/updates/index.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

function calculate(formula: string, supplied = context) {
  const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] };
  return recalculateWorkbook(book, supplied, true).sheets[0]!.cells[0]!.value;
}

describe.each(["TEXTBEFORE", "TEXTAFTER"])("%s match_end", name => {
  it.each([2, -12])("rejects Excel mode %s before selecting a result or fallback", mode => {
    const next = vi.fn(() => 0.25);
    for (const [source, delimiter] of [["abc", "x"], ["a-b", "-"], ["abc", ""], ["", ""]]) {
      expect(calculate(`EXCEL.${name}("${source}","${delimiter}",-1,1,${mode},RAND())`, { ...context, random: { next } }))
        .toEqual({ kind: "error", value: "#VALUE!" });
    }
    expect(next).not.toHaveBeenCalled();
  });

  it("retains valid modes, integer coercion and native conventions", () => {
    // Fractional controls preserve existing truncation; the saved Excel oracle
    // below establishes invalid integer modes only, not fractional semantics.
    for (const mode of ["0", '"0"', "FALSE", "0.9", "-0.9"]) {
      expect(calculate(`EXCEL.${name}("abc","x",-1,1,${mode},"missing")`))
        .toEqual({ kind: "string", value: "missing" });
    }
    for (const mode of ["1", '"1"', "TRUE", "1.9"]) {
      expect(calculate(`EXCEL.${name}("abc","x",-1,1,${mode},1/0)`))
        .toEqual({ kind: "string", value: name === "TEXTBEFORE" ? "" : "abc" });
    }
    for (const mode of [2, -12]) {
      expect(calculate(`${name}("abc","x",-1,1,${mode},"missing")`))
        .toEqual({ kind: "string", value: "missing" });
    }
  });

  it("honors caller cancellation and workbook work limits", () => {
    const formula = `EXCEL.${name}("abc","x",-1,1,2,"missing")`;
    expect(() => calculate(formula, { ...context, signal: AbortSignal.abort(new Error("cancelled")) }))
      .toThrow("cancelled");
    expect(() => calculate(formula, { ...context, limits: { ...context.limits, workbookWork: 0 } }))
      .toThrow("ssconvert workbook work limit exceeded");
  });
});

// Saved Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// TEXTBEFORE_TEXTAFTER.xlsx G39/I39/G40/I40, plus reduced 0/1 controls.
it.each([
  ["text-match-end-validation.xlsx", {
    B2: ["e", 15], B3: ["e", 15], B4: ["e", 15], B5: ["e", 15],
    B6: ["s", "missing"], B7: ["s", "missing"], B8: ["s", ""], B9: ["s", "abc"]
  }],
  ["text-boundary-excel.xlsx", {
    G39: ["e", 15], I39: ["e", 15], G40: ["e", 15], I40: ["e", 15],
    H39: ["e", 42], J39: ["e", 42], H40: ["e", 42], J40: ["e", 42]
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
    if (fixture === "text-match-end-validation.xlsx") expect(saved[address]!.f).toBe(source[address]!.f);
  }
  for (const [address, cell] of Object.entries(source)) {
    if (!address.startsWith("!") && !cell.f && cell.v !== undefined)
      expect(saved[address], address).toMatchObject({ t: cell.t, v: cell.v });
  }
  expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula))
    .toEqual(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula));
  let restored = await readXlsx(output, context);
  for (const cell of calculated.sheets[0]!.cells.filter(cell => cell.formula)) {
    expect(restored.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
      .toMatchObject({ formula: cell.formula, value: cell.value, cachedResult: cell.value, formulaDirty: false });
  }
  if (fixture === "text-boundary-excel.xlsx") {
    // Changing E39 invalidates the saved #VALUE! result and selects the boundary;
    // changing it back must reject the mode again without replacing the formula.
    for (const mode of ["1", "2"]) {
      const updated = setCellText(restored, { sheet: restored.sheets[0]!.id,
        startRow: 38, endRow: 38, startColumn: 4, endColumn: 4 }, mode, context);
      const changed = recalculateWorkbook(updated, context);
      restored = changed;
      const cells = read(await createXlsxWriter("2008")(changed, [], context)).Sheets[book.sheets[0]!.name]!;
      expect(cells.G39).toMatchObject({ t: mode === "1" ? "s" : "e", v: mode === "1" ? source.A39!.v : 15, f: saved.G39!.f });
      expect(cells.I39).toMatchObject({ t: mode === "1" ? "s" : "e", v: mode === "1" ? "" : 15, f: saved.I39!.f });
    }
  }
});
