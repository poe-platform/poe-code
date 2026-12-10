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

it.each([
  { file: "accrint-settlement.xlsx", sheet: "Report", firstRow: 0, values: [116944.44, 66944.44, 50000] },
  { file: "accrint-excel.xlsx", sheet: "Sheet1", firstRow: 3, values: [116.94444444444446, 66.94444444444446] }
])("preserves coupon-accrual elections when recalculating $file", async ({ file, sheet, firstRow, values }) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL(`./fixtures/${file}`, import.meta.url))));
  const input = await readXlsx(await readFuseFile(fs, "/input.xlsx"), context);
  const original = input.sheets.find(item => item.name === sheet)!;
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
    const report = output.sheets.find(item => item.name === sheet)!;
    for (const [row, value] of values.entries()) expect(report.cells.find(cell => cell.row === row + firstRow && cell.column === 1)).toMatchObject({
      formula: original.cells.find(cell => cell.row === row + firstRow && cell.column === 1)!.formula,
      value: { kind: "number", value: expect.closeTo(value, 8) }, cachedResult: { kind: "number", value: expect.closeTo(value, 8) }
    });
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
