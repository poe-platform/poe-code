import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

for (const exportType of ["Gnumeric_Excel:xlsx", "Gnumeric_Excel:xlsx2"]) {
  for (const destination of ["new", "existing", "input"] as const) {
    it(`rejects chart-sheet loss in ${exportType} without changing the ${destination} destination`, async () => {
      const fs = new MemoryFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
      const input = new Uint8Array(await readFile(new URL("../../xlsx-ast/src/fixtures/receipts-chartsheet.xlsx", import.meta.url)));
      await fs.writeFile("/input.xlsx", input);
      if (destination === "existing") await fs.writeFile("/saved.xlsx", new TextEncoder().encode("existing workbook"));
      const output = destination === "input" ? "input.xlsx" : "saved.xlsx";
      try {
        const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
          command: "ssconvert", cwd: "/", env: {}, fs: fs.fuse!,
          ...createCommandArguments(["--export-type", exportType, "input.xlsx", output]), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
          registerCleanup(cleanup) { cleanups.push(cleanup); }
        });
        expect(result.exitCode, errors.join("")).not.toBe(0);
        expect(errors.join("")).toContain("export would lose workbook tabs");
        expect(await fs.readFile("/input.xlsx")).toEqual(input);
        if (destination === "existing") expect(new TextDecoder().decode(await fs.readFile("/saved.xlsx"))).toBe("existing workbook");
        else if (destination === "new") await expect(fs.readFile("/saved.xlsx")).rejects.toThrow();
      } finally {
        for (const cleanup of cleanups.reverse()) await cleanup();
      }
    });
  }
}
