import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

it.each(["countif-missing-price", "countif-error-excel"])("counts error-valued criteria through XLSX recalculation (%s)", async name => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 1000000 }
  };
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${name}.xlsx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    const batch = name === "countif-missing-price";
    const sheet = book.sheets.find(sheet => sheet.name === (batch ? "Review" : "Sheet1"))!;
    const value = { kind: "number", value: 1 };
    expect(sheet.cells.find(cell => cell.row === (batch ? 0 : 5) && cell.column === (batch ? 1 : 6)))
      .toMatchObject({ value, cachedResult: value, formula: expect.any(String) });
    if (batch) {
      expect(sheet.cells.find(cell => cell.row === 1 && cell.column === 1)?.value)
        .toEqual({ kind: "string", value: "REVIEW" });
      expect(sheet.cells.find(cell => cell.row === 2 && cell.column === 1)?.value).toEqual(value);
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
