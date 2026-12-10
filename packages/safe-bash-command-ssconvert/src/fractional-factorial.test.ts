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

// Reference reduced from IronCalc's Excel-calculated FACT_DOUBLEFACT.xlsx:
// https://github.com/IronCalc/IronCalc/blob/4b72c356200583572b2de0327710f81515b5604c/xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/FACT_DOUBLEFACT.xlsx
it.each([
  { fixture: "fractional-factorial", sheet: "Report", cells: [[0, 1, 24], [1, 1, 1080], [2, 1, 1080]] },
  { fixture: "fractional-factorial-reference", sheet: "Sheet1", cells: [[5, 1, 24], [5, 2, 8]] }
])("preserves Excel factorial counts in $fixture after recalculation", async ({ fixture, sheet, cells }) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url))));
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "result.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const workbook = await readXlsx(await readFuseFile(fs, "/result.xlsx"), context);
    const report = workbook.sheets.find(candidate => candidate.name === sheet)!;
    for (const [row, column, expected] of cells) {
      const cell = report.cells.find(cell => cell.row === row && cell.column === column)!;
      expect(cell.value).toEqual({ kind: "number", value: expected });
      expect(cell.cachedResult).toEqual(cell.value);
    }
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
