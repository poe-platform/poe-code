import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

for (const fixture of ["payment-hold-drawing", "cash-flow-drawing"]) {
  for (const existing of [false, true]) {
    it(`rejects ${fixture} without ${existing ? "overwriting" : "creating"} the output`, async () => {
      const fs = new MemoryFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
      const input = new Uint8Array(await readFile(new URL(`../../xlsx-ast/src/fixtures/${fixture}.xlsx`, import.meta.url)));
      await fs.writeFile("/input.xlsx", input);
      if (existing) await fs.writeFile("/saved.xlsx", new TextEncoder().encode("existing workbook"));
      try {
        const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
          command: "ssconvert", cwd: "/", env: {}, fs: fs.fuse!,
          ...createCommandArguments(["input.xlsx", "saved.xlsx"]), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
          registerCleanup(cleanup) { cleanups.push(cleanup); }
        });
        expect(result.exitCode, errors.join("")).not.toBe(0);
        expect(errors.join("")).toContain("Unsupported XLSX worksheet drawing");
        expect(await fs.readFile("/input.xlsx")).toEqual(input);
        if (existing) expect(new TextDecoder().decode(await fs.readFile("/saved.xlsx"))).toBe("existing workbook");
        else await expect(fs.readFile("/saved.xlsx")).rejects.toThrow();
      } finally {
        for (const cleanup of cleanups.reverse()) await cleanup();
      }
    });
  }
}
