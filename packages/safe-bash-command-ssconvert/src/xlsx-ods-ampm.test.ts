import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { utils, write } from "@e965/xlsx";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { odsFormat } from "./formats/ods.js";

it("preserves XLSX 12-hour time values and display when converting to ODS", async () => {
  const context: CapabilityContext = { signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  const input = utils.book_new();
  const sheet = utils.aoa_to_sheet([[0.75, 0.25, 0, 0.5], [0.75, 0.25, 0, 0.5]]);
  for (const column of ["A", "B", "C", "D"]) {
    sheet[`${column}1`].z = "h:mm AM/PM";
    sheet[`${column}2`].z = "h:mm:ss AM/PM";
  }
  utils.book_append_sheet(input, sheet, "Times");
  const bytes: Uint8Array = write(input, { type: "buffer", bookType: "xlsx" });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.xlsx", bytes);
  const cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs, ...createCommandArguments(["in.xlsx", "out.ods"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(chunk) { errors.push(new TextDecoder().decode(chunk)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readOdf(await readFuseFile(fs, "/out.ods"), context);
    const cells = book.sheets[0]!.cells;
    expect(cells.map(cell => cell.value)).toMatchObject([0.75, 0.25, 0, 0.5, 0.75, 0.25, 0, 0.5]
      .map(value => ({ kind: "number", value })));
    expect(await Promise.all(cells.map(cell => renderCellText(cell, book, context, "preserve")))).toEqual([
      "6:00 PM", "6:00 AM", "12:00 AM", "12:00 PM",
      "6:00:00 PM", "6:00:00 AM", "12:00:00 AM", "12:00:00 PM"
    ]);
    expect(await readFuseFile(fs, "/in.xlsx")).toEqual(new Uint8Array(bytes));
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
