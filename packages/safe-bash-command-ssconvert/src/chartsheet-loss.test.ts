import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { readXlsx } from "./codecs/xlsx.js";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";

for (const exportType of ["Gnumeric_Excel:xlsx", "Gnumeric_Excel:xlsx2"]) {
  for (const destination of ["new", "existing", "input"] as const) {
    it(`retains chart sheets in ${exportType} with the ${destination} destination`, async () => {
      const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
      const input = new Uint8Array(await readFile(new URL("./fixtures/xlsx-ast/receipts-chartsheet.xlsx", import.meta.url)));
      await writeFuseFile(fs, "/input.xlsx", input);
      if (destination === "existing") await writeFuseFile(fs, "/saved.xlsx", new TextEncoder().encode("existing workbook"));
      const output = destination === "input" ? "input.xlsx" : "saved.xlsx";
      try {
        const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
          command: "ssconvert", cwd: "/", env: {}, fs: fs,
          ...createCommandArguments(["--export-type", exportType, "input.xlsx", output]), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
          registerCleanup(cleanup) { cleanups.push(cleanup); }
        });
        expect(result.exitCode, errors.join("")).toBe(0);
        expect(errors.join("")).toBe("");
        const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
          environment: { env: {}, locale: "C", timezone: "UTC" } };
        const original = await readXlsx(input, context);
        const saved = await readXlsx(await readFuseFile(fs, "/" + output), context);
        expect(saved.sheets.map(sheet => sheet.name)).toEqual(["Receipts", "Management report"]);
        expect(saved.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })))
          .toEqual(original.sheets[0]!.cells.map(({ row, column, value }) => ({ row, column, value })));
        expect(saved.sheets[1]!.unsupportedRecords).toContainEqual(expect.objectContaining({ kind: "chart-sheet", disposition: "retained" }));
        expect(saved.sheets[1]!.unsupportedRecords?.[0]?.data).toEqual(original.sheets[1]!.unsupportedRecords?.[0]?.data);
        if (destination !== "input") expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
      } finally {
        for (const cleanup of cleanups.reverse()) await cleanup();
      }
    });
  }
}
