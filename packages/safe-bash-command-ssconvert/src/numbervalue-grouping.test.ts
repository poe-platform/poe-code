import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { csvFormat } from "./formats/csv.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 },
  own() {}
};

// Indian and irregular grouping must survive XLSX recalculation.
it("recalculates Indian and irregular XLSX grouping without accepting fractional grouping", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL("./fixtures/numbervalue-grouping.xlsx", import.meta.url)));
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
    expect(errors).toEqual([]);
    const output = await readXlsx(await readFuseFile(fs, "/result.xlsx"), context);
    const report = output.sheets.find(sheet => sheet.name === "Data")!;
    const expected = [
      { kind: "number", value: 100000.5 },
      { kind: "number", value: 100.5 },
      { kind: "number", value: 1234.5 },
      { kind: "number", value: 1234.5 },
      { kind: "error", value: "#VALUE!" }
    ];
    for (const [row, value] of expected.entries()) {
      expect(report.cells.find(cell => cell.row === row + 1 && cell.column === 1)).toMatchObject({
        value, cachedResult: value
      });
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});

it("converts European NUMBERVALUE grouping while preserving literal CSV text", async () => {
  const fs = createMemoryFuseFileSystem();
  const rows = [
    '=NUMBERVALUE("1.00.000,50",",",".")',
    '=NUMBERVALUE("1.0.0,5",",",".")',
    '=NUMBERVALUE("1,23.45",",",".")',
    '=NUMBERVALUE("1.0.0,5,5",",",".")',
    '=VALUE("1,00,000.50")',
    '1,00,000.50',
    '1,0,0.5'
  ];
  await writeFuseFile(fs, "/input.csv", new TextEncoder().encode(
    rows.map(row => '"' + row.split('"').join('""') + '"\n').join("")
  ));
  const errors: string[] = [];
  const result = await createSsconvertCommand({ formats: [csvFormat] }).execute({
    command: "ssconvert", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--recalc", "input.csv", "result.csv"]),
    signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } }
  });
  expect(result.exitCode, errors.join("")).toBe(0);
  expect(errors).toEqual([]);
  expect(new TextDecoder().decode(await readFuseFile(fs, "/result.csv")))
    .toBe('100000.5\n100.5\n#VALUE!\n#VALUE!\n#VALUE!\n"1,00,000.50"\n"1,0,0.5"\n');
});
