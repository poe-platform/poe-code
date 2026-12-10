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

it.each(["missing", "zero", "excel"])("preserves XNPV validation through XLSX recalculation (%s payment)", async mode => {
  const name = mode === "excel" ? "xnpv-excel-missing-payment" : `xnpv-${mode}-payment`;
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
    const output = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    const report = output.sheets.find(sheet => sheet.name === (mode === "excel" ? "Sheet1" : "Report"))!;
    const value = mode === "zero" ? { kind: "number", value: expect.closeTo(0, 8) } : { kind: "error", value: "#NUM!" };
    expect(report.cells.find(cell => cell.row === (mode === "excel" ? 6 : 0) && cell.column === (mode === "excel" ? 16 : 1)))
      .toMatchObject({ value, cachedResult: value });
    if (mode !== "excel") {
      expect(report.cells.find(cell => cell.row === 1 && cell.column === 1)?.value)
        .toEqual({ kind: "string", value: mode === "zero" ? "RELEASE" : "REVIEW" });
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
