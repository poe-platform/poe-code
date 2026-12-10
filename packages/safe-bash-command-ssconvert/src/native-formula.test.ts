import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};

// formula-original.xlsx contains A1 = 2+3, cached as 5. formula-native-saved.xlsx
// captures Spreadsheet::import_xlsx(&bytes, 50_000_000).export_xlsx(50_000_000)
// without edits; the native editor adds ssc:openformula="msoxl:=2+3".
for (const fixture of ["formula-original.xlsx", "formula-native-saved.xlsx"])
it.each([false, true])(`converts ${fixture} with recalc=%s`, async recalc => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url))));
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments([...(recalc ? ["--recalc"] : []), "input.xlsx", "result.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readXlsx(await readFuseFile(fs, "/result.xlsx"), context);
    expect(output.sheets[0]!.cells[0]).toMatchObject({
      row: 0, column: 0, formula: "=2+3",
      value: { kind: "number", value: 5 }, cachedResult: { kind: "number", value: 5 }
    });
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
