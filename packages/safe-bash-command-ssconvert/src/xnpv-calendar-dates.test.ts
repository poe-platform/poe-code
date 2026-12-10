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
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 },
  own() {}
};

it.each(["backdated", "break-even"])("preserves XNPV calendar-date results in %s XLSX", async name => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL(`./fixtures/xnpv-${name}.xlsx`, import.meta.url)));
  await writeFuseFile(fs, "/input.xlsx", input);
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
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
    const report = output.sheets.find(sheet => sheet.name === "Report")!;
    const expected = [
      name === "backdated" ? { kind: "error", value: "#NUM!" } : { kind: "number", value: expect.closeTo(0, 8) },
      { kind: "string", value: name === "backdated" ? "REVIEW" : "RELEASE" },
      { kind: "number", value: expect.closeTo(0, 8) }
    ];
    for (const [row, value] of expected.entries()) {
      expect(report.cells.find(cell => cell.row === row && cell.column === 1)).toMatchObject({
        value, cachedResult: value
      });
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
