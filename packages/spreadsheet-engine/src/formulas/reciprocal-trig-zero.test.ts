import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

for (const name of ["COT", "CSC", "COTH", "CSCH"]) {
  it.each(["0", "-0", "FALSE", '"0"'])(`${name}(%s) returns division by zero`, argument => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
      { row: 0, column: 0, formula: `=${name}(${argument})`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#DIV/0!" });
  });
}

it.each(["SQRT(-1)", "ACOSH(0)", "EXP(1000)", "COT(1e-320)", "CSC(1e-320)", "COTH(1e-320)", "CSCH(1e-320)"])("preserves NUM for %s", formula => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#NUM!" });
});

// Reduced uncached fixture from IronCalc's Apache-2.0 TRIGONOMETRIC.xlsx reference:
// cbb40012a4e3a69a989058ce0e24e17438668522, COT_CSC_SEC and COTH_CSCH_SECH.
it("roundtrips zero errors, controls, live Excel formulas and unchanged input types", async () => {
  const input = await readFile(new URL("./fixtures/reciprocal-trig-zero.xlsx", import.meta.url));
  let book = await readXlsx(input, context);
  const original = read(input, { xlfn: true }).Sheets[book.sheets[0]!.name]!;
  const controls = [1, 1, 0.6420926159343306, 1.1883951057781212, 1.3130352854993312, 0.8509181282393216];
  for (let pass = 0; pass < 2; pass++) {
    const calculated = recalculateWorkbook(book, context, true);
    const results = calculated.sheets[0]!.cells.filter(cell => cell.column === 1);
    expect(results).toHaveLength(22);
    for (const cell of results.slice(0, 16)) expect(cell.value).toEqual({ kind: "error", value: "#DIV/0!" });
    const output = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(output, { xlfn: true }).Sheets[book.sheets[0]!.name]!;
    for (const [address, cell] of Object.entries(original)) {
      if (address.startsWith("!")) continue;
      if (cell.f) expect(saved[address]!.f).toBe(cell.f);
      else expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    }
    expect(saved.A9).toBeUndefined();
    for (let row = 1; row <= 16; row++) expect(saved[`B${row}`]).toMatchObject({ t: "e", v: 7 });
    for (const [index, value] of controls.entries()) {
      expect(saved[`B${index + 17}`]!.t).toBe("n");
      expect(saved[`B${index + 17}`]!.v).toBeCloseTo(value, 14);
    }
    book = await readXlsx(output, context);
  }
});
