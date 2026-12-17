import { readFile } from "node:fs/promises";
import { read, utils } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Independent Excel caches; see fixtures/ironcalc-regression-NOTICE.md.
it.each([
  ["linest-logest", { LINEST: ["F77:G79"], LOGEST: ["F54:G54"] }],
  ["trend-growth", { TREND: ["F35"], GROWTH: ["F46"] }],
  ["collinear", { Sheet3: ["C2:F3"] }]
] as [string, Record<string, string[]>][])("round-trips public %s regression examples", async (fixture, selections) => {
  const input = await readFile(new URL(`./fixtures/ironcalc-regression-${fixture}.xlsx`, import.meta.url));
  const before = read(input, { xlfn: true });
  const imported = await readXlsx(input, context);
  const calculated = recalculateWorkbook(imported, context, true);
  for (const [index, sheet] of imported.sheets.entries()) {
    expect(calculated.sheets[index]!.formulaGroups?.filter(group => !("dynamic" in group && group.dynamic)))
      .toEqual(sheet.formulaGroups?.filter(group => !("dynamic" in group && group.dynamic)));
  }
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const after = read(bytes, { xlfn: true });
  const restored = await readXlsx(bytes, context);
  expect(restored.sheets.map(sheet => sheet.formulaGroups?.filter(group => group.kind === "array")))
    .toEqual(calculated.sheets.map(sheet => sheet.formulaGroups?.filter(group => group.kind === "array")));
  for (const [name, ranges] of Object.entries(selections)) {
    const source = before.Sheets[name]!, saved = after.Sheets[name]!;
    const restoredSheet = restored.sheets.find(sheet => sheet.name === name)!;
    for (const range of ranges) {
      const bounds = utils.decode_range(range);
      for (let row = bounds.s.r; row <= bounds.e.r; row++) for (let column = bounds.s.c; column <= bounds.e.c; column++) {
        const address = utils.encode_cell({ r: row, c: column });
        const expected = source[address]!, actual = saved[address]!;
        expect(actual.t, address).toBe("n");
        expect(actual.v, address).toBeCloseTo(expected.v as number, 10);
        if (expected.f) expect(actual.f?.split(" ").join("")).toBe(expected.f.split(" ").join(""));
        if (expected.F) expect(actual.F).toBe(expected.F);
        const cell = restoredSheet.cells.find(cell => cell.row === row && cell.column === column)!;
        expect(cell.value).toEqual({ kind: "number", value: actual.v });
      }
    }
    // Every literal input keeps its original type and value through recalculation.
    for (const [address, cell] of Object.entries(source)) {
      if (address.startsWith("!") || cell.f || cell.F || cell.t === "z") continue;
      expect(saved[address], address).toMatchObject({ t: cell.t, v: cell.v });
    }
  }
});
