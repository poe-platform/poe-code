import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { odsFormat } from "./formats/ods.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("exports INDEX arrays and references through the published ODS dependency", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  const context: CapabilityContext = { signal, own(cleanup) { cleanups.push(cleanup); },
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  try {
    const input = await readFile(new URL("../../spreadsheet-format-ods/src/fixtures/index/minimal.xlsx", import.meta.url));
    await writeFuseFile(fs, "/input.xlsx", input);
    const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs, signal,
      ...createCommandArguments(["--recalc", "input.xlsx", "output.ods"]),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readFuseFile(fs, "/output.ods");
    const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("content.xml"));
    for (const formula of [
      "INDEX([.A1:.C2];2;3)", "INDEX([.A1:.C2];1;2)", "SUM(INDEX([.A1:.C2];0;2))",
      "SUM(INDEX([.A1:.C2];2;0))", "ISREF(INDEX([.A1:.C2];2;3))", "SUM([.A1:.C2])"
    ]) expect(xml).toContain(`table:formula="of:=${formula}"`);
    const book = await readOdf(output, context);
    const uncached = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
      cells: sheet.cells.map(cell => {
        if (!cell.formula) return cell;
        const { cachedResult: ignored, ...rest } = cell;
        return { ...rest, value: { kind: "blank" as const } };
      })
    })) };
    const calculated = recalculateWorkbook(uncached, context, true);
    expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual([23, 12, 34, 66, true, 102].map(value => ({ kind: typeof value, value })));
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(new Uint8Array(input));
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
