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

it.each([
  ["numeric", [3, 4, 3, 4, 12, 3]],
  ["profile", [0, "#NUM!", 4, 3, 12]]
] as const)("exports portable %s aggregates through published dependencies without losing Excel semantics", async (fixture, expected) => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const cleanups: (() => void | Promise<void>)[] = [];
  const context: CapabilityContext = { signal, own(cleanup) { cleanups.push(cleanup); },
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  const input = await readFile(new URL(`../../spreadsheet-format-ods/src/fixtures/aggregation/${fixture}.xlsx`, import.meta.url));
  await writeFuseFile(fs, "/input.xlsx", input);
  try {
    const errors: string[] = [];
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
    expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.COUNT");
    expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.AVERAGE");
    const book = await readOdf(output, context);
    const uncached = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
      cells: sheet.cells.map(cell => {
        if (!cell.formula) return cell;
        const { cachedResult: ignored, ...rest } = cell;
        return { ...rest, value: { kind: "blank" as const }, formulaDirty: true };
      })
    })) };
    const calculated = recalculateWorkbook(uncached, context, true);
    expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual(expected.map(value => ({ kind: typeof value === "number" ? "number" : "error", value })));
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(new Uint8Array(input));
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
