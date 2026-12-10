import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("keeps regional sales refreshable through ordinary ssconvert XLSX conversion", async () => {
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  await writeFuseFile(fs, "/regions.xlsx", new Uint8Array(await readFile(new URL("../../xlsx-ast/src/fixtures/regional-sales-pivot.xlsx", import.meta.url))));
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["regions.xlsx", "saved.xlsx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const saved = readZipArchiveEntries(await readFuseFile(fs, "/saved.xlsx"));
    const roots = [...saved.values()].map(bytes => parseXml(new TextDecoder().decode(bytes)));
    expect(roots.filter(node => node.localName === "pivotCacheDefinition")).toHaveLength(1);
    expect(roots.filter(node => node.localName === "pivotCacheRecords")).toHaveLength(1);
    expect(roots.filter(node => node.localName === "pivotTableDefinition")).toHaveLength(1);
    expect(roots.find(node => node.localName === "workbook")?.children.some(n => n.localName === "pivotCaches")).toBe(true);
    expect(errors.join("")).not.toContain("pivot");
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
