import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

it.each(["", "_xlfn."])("saves Friday–Saturday schedules with the %s function prefix", async prefix => {
  const context: CapabilityContext = {
    signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
    own() {}
  };
  const fs = new MemoryFileSystem();
  const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/international-workdays.xlsx", import.meta.url))));
  const report = new TextDecoder().decode(parts.get("xl/worksheets/sheet2.xml"));
  parts.set("xl/worksheets/sheet2.xml", new TextEncoder().encode(report
    .replace("WORKDAY.INTL(", `${prefix}WORKDAY.INTL(`)
    .replace("NETWORKDAYS.INTL(", `${prefix}NETWORKDAYS.INTL(`)));
  await fs.writeFile("/input.xlsx", createStoredZipArchive(Object.fromEntries(parts)));
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs.fuse!,
      ...createCommandArguments(["--recalc", "input.xlsx", "result.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readXlsx(await fs.readFile("/result.xlsx"), context);
    const cells = output.sheets.find(sheet => sheet.name === "Report")!.cells.filter(cell => cell.column === 1);
    expect(cells.map(cell => cell.value)).toEqual([45669, 2, 45669].map(value => ({ kind: "number", value })));
    expect(cells.map(cell => cell.cachedResult)).toEqual(cells.map(cell => cell.value));
    expect(cells.map(cell => cell.formula?.toUpperCase())).toEqual([
      "=WORKDAY.INTL(INVOICES!B1,1,INVOICES!B3)",
      "=NETWORKDAYS.INTL(INVOICES!B1,INVOICES!B2,INVOICES!B3)", "=INVOICES!B2"
    ]);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
