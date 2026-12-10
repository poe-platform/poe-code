import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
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

// The source caches #VALUE!, INCOMPLETE, and 60 for a quote with one pending quantity.
it.each(["pending", "blank", "zero"] as const)("keeps the XLSX release decision correct with a %s quantity", async quantity => {
  let input: Uint8Array = new Uint8Array(await readFile(new URL("./fixtures/mmult-pending-quantity.xlsx", import.meta.url)));
  if (quantity !== "pending") {
    const parts = readZipArchiveEntries(input);
    const sheet = new TextDecoder().decode(parts.get("xl/worksheets/sheet1.xml"));
    const pending = '<ns0:c r="B2" t="str"><ns0:v>Pending</ns0:v></ns0:c>';
    expect(sheet).toContain(pending);
    parts.set("xl/worksheets/sheet1.xml", new TextEncoder().encode(sheet.replace(pending,
      quantity === "blank" ? "" : '<ns0:c r="B2" t="n"><ns0:v>0</ns0:v></ns0:c>')));
    input = createStoredZipArchive(Object.fromEntries(parts));
  }
  const fs = createMemoryFuseFileSystem();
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
    const bytes = await readFuseFile(fs, "/result.xlsx");
    const reportXml = new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet2.xml"));
    expect(reportXml).toContain("MMULT(");
    expect(reportXml).not.toContain("EXCEL.MMULT");
    const output = await readXlsx(bytes, context);
    const report = output.sheets.find(sheet => sheet.name === "Report")!;
    const expected = [
      quantity === "zero" ? { kind: "number", value: 60 } : { kind: "error", value: "#VALUE!" },
      { kind: "string", value: quantity === "zero" ? "RELEASE" : "INCOMPLETE" },
      { kind: "number", value: 60 }
    ];
    for (const [row, value] of expected.entries()) {
      expect(report.cells.find(cell => cell.row === row && cell.column === 1)).toMatchObject({ value, cachedResult: value });
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
