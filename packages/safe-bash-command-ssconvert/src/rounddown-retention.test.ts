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
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 },
  own() {}
};

// A 90%-paid contract must retain its unpaid tenth after XLSX recalculation.
it.each([
  { fixture: "rounddown-retention", sheet: "Report", cells: [[0, 1, 0.1], [1, 1, 5000], [2, 1, 5000]] },
  { fixture: "rounddown-excel-reference", sheet: "Sheet1", cells: [[64, 2, 0.1], [64, 3, 0.1], [64, 4, 0.1]] }
])("preserves rounding results when recalculating and saving $fixture", async ({ fixture, sheet, cells }) => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url)));
  await writeFuseFile(fs, "/input.xlsx", input);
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
    const output = await readXlsx(await readFuseFile(fs, "/result.xlsx"), context);
    const report = output.sheets.find(candidate => candidate.name === sheet)!;
    for (const [row, column, expected] of cells) {
      const value = { kind: "number", value: expected };
      expect(report.cells.find(cell => cell.row === row && cell.column === column)).toMatchObject({
        formula: expect.any(String), value, cachedResult: value
      });
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
