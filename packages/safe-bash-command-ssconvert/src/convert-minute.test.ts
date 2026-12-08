import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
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

it("preserves minute-based hours and labor charges when recalculating XLSX", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/convert-minute.xlsx", import.meta.url)));
  const fs = new MemoryFileSystem();
  await fs.writeFile("/minute.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs.fuse!,
      ...createCommandArguments(["--recalc", "minute.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readXlsx(await fs.readFile("/saved.xlsx"), context);
    const report = output.sheets.find(sheet => sheet.name === "Report")!;
    for (const [row, expected] of [1.5, 120, 1.5, 1.5].entries()) {
      const value = { kind: "number", value: expected };
      expect(report.cells.find(cell => cell.row === row && cell.column === 1)).toMatchObject({
        value, cachedResult: value
      });
    }
    expect(await fs.readFile("/minute.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
