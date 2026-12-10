import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("keeps the Excel checkbox through ordinary ssconvert XLSX conversion", async () => {
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  await writeFuseFile(fs, "/checklist.xlsx", new Uint8Array(await readFile(new URL("../../xlsx-ast/src/fixtures/checkbox-form-control.xlsx", import.meta.url))));
  const signal = new AbortController().signal;
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["checklist.xlsx", "saved.xlsx"]), signal,
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), { signal, own() {},
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 2, operations: 100000 } });
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: 1 });
    expect(book.sheets[0]!.unsupportedRecords?.find(record => record.kind === "formControls")).toBeDefined();
    expect(errors.join("")).not.toContain("record 'drawing'");
    expect(errors.join("")).not.toContain("record 'legacyDrawing'");
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
