import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

for (const fixture of ["payment-hold-drawing", "cash-flow-drawing"]) {
  for (const existing of [false, true]) {
    it(`rejects ${fixture} without ${existing ? "overwriting" : "creating"} the output`, async () => {
      const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
      const input = new Uint8Array(await readFile(new URL(`../../xlsx-ast/src/fixtures/${fixture}.xlsx`, import.meta.url)));
      await writeFuseFile(fs, "/input.xlsx", input);
      if (existing) await writeFuseFile(fs, "/saved.xlsx", new TextEncoder().encode("existing workbook"));
      try {
        const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
          command: "ssconvert", cwd: "/", env: {}, fs: fs,
          ...createCommandArguments(["input.xlsx", "saved.xlsx"]), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
          registerCleanup(cleanup) { cleanups.push(cleanup); }
        });
        expect(result.exitCode, errors.join("")).not.toBe(0);
        expect(errors.join("")).toContain("Unsupported XLSX worksheet drawing");
        expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
        if (existing) expect(new TextDecoder().decode(await readFuseFile(fs, "/saved.xlsx"))).toBe("existing workbook");
        else await expect(readFuseFile(fs, "/saved.xlsx")).rejects.toThrow();
      } finally {
        for (const cleanup of cleanups.reverse()) await cleanup();
      }
    });
  }
}
