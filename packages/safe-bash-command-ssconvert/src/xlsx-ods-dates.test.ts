import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { createXlsxWriter } from "@poe-code/xlsx-ast";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { odsFormat } from "./formats/ods.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

it.each(["2006", "2008"] as const)("preserves abbreviated XLSX %s date fields when converting to ODS", async edition => {
  const input = await createXlsxWriter(edition)({ sheets: [{ id: "s", name: "Dates", cells: [
    "m/d/yy", "d-mmm-yy", "ddd d mmm", "dddd, mmmm d, yyyy"
  ].map((format, row) => ({ row, column: 0, format, value: { kind: "number", value: 45352 } })) }] }, [], context);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["input.xlsx", "output.ods"]), signal: context.signal,
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readOdf(await readFuseFile(fs, "/output.ods"), context);
    expect(await Promise.all(book.sheets[0]!.cells.map(cell => renderCellText(cell, book, context, "preserve"))))
      .toEqual(["3/1/24", "1-Mar-24", "Fri 1 Mar", "Friday, March 1, 2024"]);
    expect(book.sheets[0]!.cells.map(cell => cell.value)).toMatchObject(
      Array.from({ length: 4 }, () => ({ kind: "number", value: 45352 })));
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
