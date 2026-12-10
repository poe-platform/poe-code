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
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 }
};

it.each([
  ["allocation", "Report", [[0, 1, -2115.2], [1, 1, -19208.51], [2, 1, -19208.51], [3, 1, -28670.37]]],
  ["excel-reference", "Sheet1", [[9, 6, -6401.0968046696526], [9, 7, -363.1764634420559]]]
] as const)("preserves cumulative loan allocations in %s", async (fixture, sheetName, expectedCells) => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/cumulative-${fixture}.xlsx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/loan.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["--recalc", "loan.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    const report = output.sheets.find(sheet => sheet.name === sheetName)!;
    for (const [row, column, expected] of expectedCells) {
      const value = { kind: "number", value: expect.closeTo(expected, 8) };
      expect(report.cells.find(cell => cell.row === row && cell.column === column)).toMatchObject({
        value, cachedResult: value
      });
    }
    expect(await readFuseFile(fs, "/loan.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
