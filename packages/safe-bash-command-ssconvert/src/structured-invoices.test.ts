import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { setCellText } from "@poe-code/spreadsheet-engine/workbook/updates/index";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx, createXlsxWriter } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 },
  own() {}
};

it.each([false, true])("preserves invoice table references through XLSX conversion (recalc=%s)", async recalc => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL("./fixtures/structured-invoices.xlsx", import.meta.url))));
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  const command = createSsconvertCommand({ formats: [xlsxFormat] });
  const convert = async (args: string[]) => {
    const result = await command.execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs, ...createCommandArguments(args),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
  };
  try {
    await convert([...(recalc ? ["--recalc"] : []), "input.xlsx", "result.xlsx"]);
    const output = await readXlsx(await readFuseFile(fs, "/result.xlsx"), context);
    const report = output.sheets.find(sheet => sheet.name === "Report")!;
    for (const row of [0, 1]) expect(report.cells.find(cell => cell.row === row && cell.column === 1)).toMatchObject({
      value: { kind: "number", value: 350 }, cachedResult: { kind: "number", value: 350 }
    });
    expect(report.cells.find(cell => cell.row === 0 && cell.column === 1)?.formula).toBe("=SUM(PaidInvoices[Revenue])");
    const invoices = output.sheets.find(sheet => sheet.name === "Invoices")!;
    expect(invoices.unsupportedRecords?.find(record => record.kind === "table")?.data).toMatchObject({
      attributes: { name: "PaidInvoices", displayName: "PaidInvoices", ref: "A1:A3" },
      children: expect.arrayContaining([expect.objectContaining({ name: "tableColumns", children: [expect.objectContaining({ attributes: { id: "1", name: "Revenue" } })] })])
    });
    const original = await readXlsx(await readFuseFile(fs, "/input.xlsx"), context);
    const edited = setCellText(original, { sheet: invoices.id, startRow: 1, endRow: 1, startColumn: 0, endColumn: 0 }, "200", context);
    const calculated = recalculateWorkbook(edited, context);
    for (const row of [0, 1]) {
      expect(edited.sheets.find(sheet => sheet.name === "Report")!.cells.find(cell => cell.row === row && cell.column === 1)?.formulaDirty).toBe(true);
      expect(calculated.sheets.find(sheet => sheet.name === "Report")!.cells.find(cell => cell.row === row && cell.column === 1)?.value).toEqual({ kind: "number", value: 450 });
    }
    const updated = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
    for (const row of [0, 1]) expect(updated.sheets.find(sheet => sheet.name === "Report")!.cells.find(cell => cell.row === row && cell.column === 1)?.value)
      .toEqual({ kind: "number", value: 450 });
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
