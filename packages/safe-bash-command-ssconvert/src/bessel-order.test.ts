import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};

// Excel-calculated reference reduced from:
// https://github.com/IronCalc/IronCalc/blob/4b72c356200583572b2de0327710f81515b5604c/xlsx/tests/calc_tests/ENGINEERING/BESSEL.xlsx
it.each([
  { fixture: "bessel-order", sheet: "Report", cells: [[0, 1], [1, 1], [2, 1]] },
  { fixture: "bessel-order-reference", sheet: "All", cells: [[9, 2], [9, 3], [9, 4], [9, 5]] }
])("preserves Excel Bessel results after recalculating $fixture", async ({ fixture, sheet, cells }) => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url)));
  await writeFuseFile(fs, "/input.xlsx", input);
  const original = (await readXlsx(input, context)).sheets.find(candidate => candidate.name === sheet)!;
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const workbook = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    const report = workbook.sheets.find(candidate => candidate.name === sheet)!;
    for (const [row, column] of cells) {
      const expected = original.cells.find(cell => cell.row === row && cell.column === column)!;
      const actual = report.cells.find(cell => cell.row === row && cell.column === column)!;
      expect(actual.value.kind).toBe("number");
      expect(expected.value.kind).toBe("number");
      if (actual.value.kind === "number" && expected.value.kind === "number")
        expect(actual.value.value).toBeCloseTo(expected.value.value, 7);
      if (sheet === "Report" && (row === 1 || row === 2)) expect(actual.value).toEqual({ kind: "number", value: 60.19 });
      expect(actual.cachedResult).toEqual(actual.value);
      expect(actual.formula).toBe(expected.formula);
    }
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
