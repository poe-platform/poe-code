import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { createXlsxWriter, readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 } };

it("recalculates and saves equal financing fees and the dependent amount due", async () => {
  const original = await readXlsx(new Uint8Array(await readFile(new URL(
    "../../safe-bash-rust/tests/fixtures/iterative-financing.xlsx", import.meta.url))), context);
  const edited = { ...original, sheets: original.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 0 && cell.column === 1 ? { ...cell, value: { kind: "number" as const, value: 20000 } } : cell) })) };
  const input = await createXlsxWriter("2008")(edited, [], context);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "result.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readXlsx(await readFuseFile(fs, "/result.xlsx"), context);
    expect(output.iteration).toEqual({ enabled: true, maximum: 250, tolerance: 1e-10 });
    for (const [row, expected] of [[1, 20000 / 9], [2, 20000 / 9], [3, 200000 / 9]]) {
      const cell = output.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)!;
      expect(cell.value.kind).toBe("number");
      if (cell.value.kind === "number") expect(Math.abs(cell.value.value - expected!)).toBeLessThan(1e-9);
      expect(cell.cachedResult).toEqual(cell.value);
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
