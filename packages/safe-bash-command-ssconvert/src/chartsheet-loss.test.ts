import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

for (const exportType of ["Gnumeric_Excel:xlsx", "Gnumeric_Excel:xlsx2"]) {
  for (const destination of ["new", "existing", "input"] as const) {
    it(`rejects chart-sheet loss in ${exportType} without changing the ${destination} destination`, async () => {
      const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
      const input = new Uint8Array(await readFile(new URL("../../xlsx-ast/src/fixtures/receipts-chartsheet.xlsx", import.meta.url)));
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
        expect(result.exitCode, errors.join("")).not.toBe(0);
        expect(errors.join("")).toContain("export would lose workbook tabs");
        expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
        if (destination === "existing") expect(new TextDecoder().decode(await readFuseFile(fs, "/saved.xlsx"))).toBe("existing workbook");
        else if (destination === "new") await expect(readFuseFile(fs, "/saved.xlsx")).rejects.toThrow();
      } finally {
        for (const cleanup of cleanups.reverse()) await cleanup();
      }
    });
  }
}
