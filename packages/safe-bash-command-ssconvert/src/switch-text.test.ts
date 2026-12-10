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
  { file: "switch-paid.xlsx", sheet: "Report", column: 1, rows: [0, 1, 2], values: [0, "SETTLED", 0] },
  { file: "switch-excel-reference.xlsx", sheet: "Sheet1", column: 8, rows: [3], values: [3] }
])("preserves Excel SWITCH results when recalculating $file", async ({ file, sheet, column, rows, values }) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL(`./fixtures/${file}`, import.meta.url))));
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
    for (const [index, row] of rows.entries()) {
      const value = { kind: typeof values[index] === "number" ? "number" : "string", value: values[index] };
      expect(report.cells.find(cell => cell.row === row && cell.column === column)).toMatchObject({ value, cachedResult: value });
    }
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
