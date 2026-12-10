import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

it.each([
  ["networkdays-credit.xlsx", "Report", 1, [-5, -1200, 5]],
  ["networkdays-reference.xlsx", "Sheet1", 2, [-8]]
] as const)("preserves signed NETWORKDAYS results when recalculating %s", async (fixture, sheetName, column, expected) => {
  const context: CapabilityContext = {
    signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
    own() {}
  };
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url))));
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
    const cells = output.sheets.find(sheet => sheet.name === sheetName)!.cells.filter(cell => cell.column === column);
    expect(cells.map(cell => cell.value)).toEqual(expected.map(value => ({ kind: "number", value })));
    expect(cells.map(cell => cell.cachedResult)).toEqual(cells.map(cell => cell.value));
    expect(cells.every(cell => cell.formula)).toBe(true);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
