import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createZipCodec, type ZipLimits } from "@poe-code/office-package";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("preserves the offline price cache through ssconvert saves", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/quote.xlsx", new Uint8Array(await readFile(new URL("../../xlsx-ast/src/fixtures/external-price-quote.xlsx", import.meta.url))));
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  const signal = new AbortController().signal;
  const limits: ZipLimits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
    maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
  try {
    for (const [input, output] of [["quote.xlsx", "saved.xlsx"], ["saved.xlsx", "saved-again.xlsx"]]) {
      const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs: fs,
        ...createCommandArguments([input!, output!]), signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      const zip = createZipCodec(), archive = await zip.readZipArchive(await readFuseFile(fs, "/" + output), limits, signal);
      const parts = new Map<string, string>();
      for (const entry of archive.entries) {
        let text = ""; for await (const chunk of zip.decodeZipEntry(entry, limits, signal)) text += new TextDecoder().decode(chunk);
        parts.set(entry.name, text);
      }
      const link = parts.get("xl/externalLinks/externalLink1.xml")!;
      expect(link).toContain('sheetName val="Catalog"');
      expect(link).toContain('sheetData sheetId="0"');
      expect(link).toContain('<cell r="A1" t="n"><v>120</v></cell>');
      expect(parts.get("xl/externalLinks/_rels/externalLink1.xml.rels")).toContain('Target="prices.xlsx"');
      expect(parts.get("xl/workbook.xml")).toContain("<externalReference ");
    }
    expect(errors.join("")).not.toContain("workbook record 'externalLink'");
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});

it("keeps the price cache with its workbook when export renumbers links", async () => {
  const { readXlsx, createXlsxWriter } = await import("./codecs/xlsx.js");
  const { defaultSsconvertLimits } = await import("@poe-code/spreadsheet-engine");
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = new Uint8Array(await readFile(new URL("../../xlsx-ast/src/fixtures/external-price-quote.xlsx", import.meta.url)));
  const imported = await readXlsx(input, context);
  const book = { ...imported, sheets: [
    { id: "earlier", name: "Earlier", cells: [{ row: 0, column: 0, formula: "=['other.xlsx']Other!A1", value: { kind: "number" as const, value: 7 } }] },
    ...imported.sheets
  ] };
  const zip = createZipCodec();
  const limits: ZipLimits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
    maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
  const archive = await zip.readZipArchive(await createXlsxWriter("2008")(book, [], context), limits, context.signal);
  const parts = new Map<string, string>();
  for (const entry of archive.entries) {
    let text = ""; for await (const chunk of zip.decodeZipEntry(entry, limits, context.signal)) text += new TextDecoder().decode(chunk);
    parts.set(entry.name, text);
  }
  const priceLink = [...parts].find(([path, text]) => path.includes("externalLinks/_rels/") && text.includes('Target="prices.xlsx"'))![0];
  expect(priceLink).toBe("xl/externalLinks/_rels/externalLink2.xml.rels");
  const link = parts.get(priceLink.replace("_rels/", "").replace(".rels", ""))!;
  expect(link).toContain('<cell r="A1" t="n"><v>120</v></cell>');
  expect(link).toContain('sheetName val="Catalog"');
});
