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
  { file: "bit-flags.xlsx", sheet: "Report", cells: [[0, 1, 72], [1, 1, "SKIP"], [2, 1, 72]] },
  { file: "bitwise-numeric-text.xlsx", sheet: "Sheet1", cells: [[16, 2, 72], [16, 3, 507], [16, 4, 435]] }
] as const)("preserves numeric-text bitwise results when recalculating $file", async ({ file, sheet, cells }) => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 1000000 }
  };
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL(`./fixtures/${file}`, import.meta.url))));
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const errors: string[] = [];
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    const report = book.sheets.find(candidate => candidate.name === sheet)!;
    for (const [row, column, value] of cells) {
      const cell = report.cells.find(cell => cell.row === row && cell.column === column)!;
      expect(cell.value).toEqual({ kind: typeof value === "number" ? "number" : "string", value });
      expect(cell.formula).toBeDefined();
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
