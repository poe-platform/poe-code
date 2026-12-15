import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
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

it("exports portable SUMPRODUCT through the published ODS dependency and recalculates roundtrips", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const cleanups: (() => void | Promise<void>)[] = [];
  const context: CapabilityContext = { signal, own(cleanup) { cleanups.push(cleanup); },
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  const input = await readFile(new URL("../../spreadsheet-format-ods/src/fixtures/sumproduct/minimal.xlsx", import.meta.url));
  const expected = [4, 6, 6, 69, 6];
  await writeFuseFile(fs, "/input.xlsx", input);
  try {
    for (const args of [
      ["--recalc", "input.xlsx", "bridge.ods"],
      ["--recalc", "bridge.ods", "roundtrip.xlsx"],
      ["--recalc", "roundtrip.xlsx", "repeated.ods"]
    ]) {
      const errors: string[] = [];
      const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs, signal,
        ...createCommandArguments(args), stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
    }
    const formulas: string[][] = [];
    for (const path of ["/bridge.ods", "/repeated.ods"]) {
      const output = await readFuseFile(fs, path);
      const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("content.xml"));
      expect(xml).not.toContain("ORG.GNUMERIC.SUMPRODUCT");
      expect(xml).toContain('of:=SUMPRODUCT(IF(ISLOGICAL([.A1:.B2]);0;[.A1:.B2]);IF(ISLOGICAL([.D1:.E2]);0;[.D1:.E2]))');
      const book = await readOdf(output, context);
      formulas.push(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.formula!));
      const uncached = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet,
        cells: sheet.cells.map(cell => {
          if (!cell.formula) return cell;
          const { cachedResult: ignored, ...rest } = cell;
          return { ...rest, value: { kind: "blank" as const }, formulaDirty: true };
        })
      })) };
      const calculated = recalculateWorkbook(uncached, context, true);
      expect(calculated.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
        .toEqual(expected.map(value => ({ kind: "number", value })));
    }
    expect(formulas[1]).toEqual(formulas[0]);
    const roundtrip = read(await readFuseFile(fs, "/roundtrip.xlsx"));
    expect(expected.map((_, row) => roundtrip.Sheets[roundtrip.SheetNames[0]!]![`J${row + 1}`]!.v)).toEqual(expected);
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(new Uint8Array(input));
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
