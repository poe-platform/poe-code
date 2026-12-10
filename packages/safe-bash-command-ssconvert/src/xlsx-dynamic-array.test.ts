import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";

it("keeps the dynamic payee roster metadata through an ordinary ssconvert save", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  await writeFuseFile(fs, "/payees.xlsx", new Uint8Array(await readFile(new URL("../../xlsx-ast/src/fixtures/dynamic-payees.xlsx", import.meta.url))));
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["payees.xlsx", "saved.xlsx"]), signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), { signal, own() {}, limits: defaultSsconvertLimits,
      environment: { env: {}, locale: "C", timezone: "UTC" } });
    expect(book.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 2)?.style?.xlsxCellMetadata).toBe("1");
    expect(book.unsupportedRecords).toContainEqual(expect.objectContaining({ kind: "metadata", disposition: "retained" }));
    expect(errors.join("")).not.toContain("does not export workbook record 'metadata'");
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
