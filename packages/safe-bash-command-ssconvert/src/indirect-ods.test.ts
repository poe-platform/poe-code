import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createZipCodec } from "@poe-code/office-package";
import { createXlsxWriter } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { odsFormat } from "./formats/ods.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("exports XLSX INDIRECT through the published ODS dependency as OpenFormula", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  const context: CapabilityContext = { signal, own(cleanup) { cleanups.push(cleanup); },
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  try {
    const input = await createXlsxWriter("2008")({ sheets: [{ id: "data", name: "Data", cells: [
      { row: 0, column: 0, value: { kind: "number", value: 3 } },
      { row: 1, column: 0, value: { kind: "number", value: 17 } },
      ...['=EXCEL.INDIRECT("A1")', '=EXCEL.INDIRECT("R2C1",FALSE)',
        '=EXCEL.INDIRECT("A1",TRUE)', '=SUM(A1:A2)'].map((formula, row) =>
        ({ row, column: 1, formula, value: { kind: "blank" as const } }))
    ] }] }, [], context);
    await writeFuseFile(fs, "/input.xlsx", input);
    const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs, signal,
      ...createCommandArguments(["--recalc", "input.xlsx", "output.ods"]),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const zip = createZipCodec(), limits = { maxArchiveBytes: 100000, maxEntryBytes: 100000, maxTotalBytes: 100000,
      maxMembers: 10, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 100000, chunkSize: 4096 };
    const archive = await zip.readZipArchive(await readFuseFile(fs, "/output.ods"), limits, signal);
    const chunks: Uint8Array[] = [];
    for await (const chunk of zip.decodeZipEntry(archive.entries.find(entry => entry.name === "content.xml")!, limits, signal))
      chunks.push(chunk);
    const xml = Buffer.concat(chunks).toString("utf8");
    for (const formula of ['INDIRECT(&quot;A1&quot;)', 'INDIRECT(&quot;R2C1&quot;;FALSE())',
      'INDIRECT(&quot;A1&quot;;TRUE())', 'SUM([.A1:.A2])']) expect(xml).toContain(`table:formula="of:=${formula}"`);
    expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.INDIRECT");
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
