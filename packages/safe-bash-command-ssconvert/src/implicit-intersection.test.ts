import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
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

it("preserves current-row commissions and their total through XLSX recalculation", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/implicit-intersection.xlsx", import.meta.url)));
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
    const bytes = await fs.readFile("/result.xlsx");
    const xml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml"));
    expect(xml).toContain("_xlfn.SINGLE(A2:A3)");
    const output = await readXlsx(bytes, context);
    const report = output.sheets.find(sheet => sheet.name === "Commission")!;
    for (const [index, amount] of [400, 900, 1300].entries()) {
      const value = { kind: "number", value: amount };
      expect(report.cells.find(cell => cell.row === index + 1 && cell.column === 2)).toMatchObject({ value, cachedResult: value });
    }
    expect(await fs.readFile("/input.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
