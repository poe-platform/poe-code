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

// Excel fixture reduced from IronCalc calc_tests/LOOKUP_AND_REFERENCE/CHOOSE.xlsx
// at 4b72c356200583572b2de0327710f81515b5604c; its cached B10 result is 68.
it.each([
  { file: "choose-collections", sheet: "Report", rows: [0, 1, 2], value: 6000 },
  { file: "choose-excel", sheet: "CHOOSE", rows: [9], value: 68 }
])("preserves CHOOSE range endpoints when recalculating $file", async ({ file, sheet, rows, value }) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL(`./fixtures/${file}.xlsx`, import.meta.url))));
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
    const report = output.sheets.find(entry => entry.name === sheet)!;
    for (const row of rows) expect(report.cells.find(cell => cell.row === row && cell.column === 1)).toMatchObject({
      value: { kind: "number", value }, cachedResult: { kind: "number", value }
    });
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
