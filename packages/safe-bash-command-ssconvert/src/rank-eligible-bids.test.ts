import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

it.each(["rank-eligible-bids.xlsx", "rank-excel-reference.xlsx"])("preserves Excel ranking results when recalculating %s", async fixture => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 }
  };
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/bids.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["--recalc", "bids.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    const original = await readXlsx(input, context);
    let checked = 0;
    for (const sheet of original.sheets) {
      const saved = output.sheets.find(candidate => candidate.name === sheet.name)!;
      for (const cell of sheet.cells.filter(cell => cell.formula)) {
        expect(saved.cells.find(candidate => candidate.row === cell.row && candidate.column === cell.column)).toMatchObject({
          value: cell.value, cachedResult: cell.value
        });
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(await readFuseFile(fs, "/bids.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
