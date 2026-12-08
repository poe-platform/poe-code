import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};

// Inventory lookup with an omitted fallback; independently checked with Gnumeric and LibreOffice.
it("preserves missing XLOOKUP errors and review flags when recalculating XLSX", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/xlookup-omitted-fallback.xlsx", import.meta.url)));
  const fs = new MemoryFileSystem();
  await fs.writeFile("/input.xlsx", input);
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs.fuse!,
      ...createCommandArguments(["--recalc", "input.xlsx", "result.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readXlsx(await fs.readFile("/result.xlsx"), context);
    const report = output.sheets.find(sheet => sheet.name === "Report")!;
    const expected = [
      { kind: "error", value: "#N/A" },
      { kind: "string", value: "REVIEW" },
      { kind: "string", value: "REVIEW" }
    ];
    for (const [row, value] of expected.entries()) {
      const cell = report.cells.find(cell => cell.row === row && cell.column === 1)!;
      expect(cell.value).toEqual(value);
      expect(cell.cachedResult).toEqual(value);
    }
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
