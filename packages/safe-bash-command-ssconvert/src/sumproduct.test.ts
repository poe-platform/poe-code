import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { csvFormat } from "./formats/csv.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 },
  own() {}
};

it.each(["xlsx", "csv"])("recalculates SUMPRODUCT array expressions from uncached XLSX to %s", async extension => {
  const fixture = "sumproduct-arrays.xlsx";
  const sheetName = "F";
  const expected = [72.25, 27, 27, 2, 72.25, 4, 100, 734].map((value, row) => [row, 1, value] as const);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url))));
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat, csvFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["--recalc", "input.xlsx", `result.${extension}`]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    if (extension === "csv") {
      const output = new TextDecoder().decode(await readFuseFile(fs, "/result.csv"));
      expect(output.trim().split("\n").map(line => Number(line.slice(line.lastIndexOf(",") + 1))))
        .toEqual(expected.map(([, , value]) => value));
      return;
    }
    const output = await readXlsx(await readFuseFile(fs, "/result.xlsx"), context);
    const report = output.sheets.find(sheet => sheet.name === sheetName)!;
    for (const [row, column, value] of expected) {
      expect(report.cells.find(cell => cell.row === row && cell.column === column)).toMatchObject({
        value: { kind: "number", value }, cachedResult: { kind: "number", value }
      });
    }
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
