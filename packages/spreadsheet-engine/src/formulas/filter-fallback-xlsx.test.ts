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

// Saved Excel oracle and license: fixtures/filter-fallback-NOTICE.md.
it.each([
  ["reduced", { A4: false, A5: true, A6: false, A7: 20, A8: false }],
  ["excel", { D17: false }]
] as const)("returns FILTER fallback values through XLSX save/reload: %s", async (fixture, expected) => {
  const input = await readFile(new URL(`./fixtures/filter-fallback-${fixture}.xlsx`, import.meta.url));
  let book = await readXlsx(input, context);
  for (let pass = 0; pass < 2; pass++) {
    const calculated = recalculateWorkbook(book, context, true);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = read(bytes, { xlfn: true }).Sheets[book.sheets[0]!.name]!;
    for (const [address, value] of Object.entries(expected)) {
      expect(saved[address], address).toMatchObject({ t: typeof value === "boolean" ? "b" : "n", v: value });
      expect(saved[address]!.f).toBeTruthy();
    }
    const restored = await readXlsx(bytes, context);
    expect(restored.sheets[0]!.formulaGroups).toEqual(calculated.sheets[0]!.formulaGroups);
    for (const address of Object.keys(expected)) {
      const { r, c } = utils.decode_cell(address);
      const cell = calculated.sheets[0]!.cells.find(value => value.row === r && value.column === c)!;
      const reloaded = restored.sheets[0]!.cells.find(value => value.row === r && value.column === c)!;
      expect(reloaded.value).toEqual(cell.value);
      if (cell.formula) expect(reloaded.formula).toBe(cell.formula);
    }
    book = restored;
  }
});
