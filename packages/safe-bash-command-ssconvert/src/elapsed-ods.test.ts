import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createZipCodec } from "@poe-code/office-package";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { odsFormat } from "./formats/ods.js";
import { xlsxFormat } from "./formats/xlsx.js";

// Produced by openpyxl: 1.25 and 2.5 days with [hh]:mm:ss, [mm]:ss and [h]:mm:ss.
it.each(["odf", "openoffice"])("preserves XLSX elapsed-time styles in %s output", async profile => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const input = await readFile(new URL("./fixtures/elapsed-times.xlsx", import.meta.url));
  await writeFuseFile(fs, "/in.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs, signal,
      ...createCommandArguments(["-T", `Gnumeric_OpenCalc:${profile}`, "in.xlsx", "out.ods"]),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const zip = createZipCodec(), limits = { maxArchiveBytes: 1000000, maxEntryBytes: 1000000, maxTotalBytes: 1000000,
      maxMembers: 100, maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 10000, maxTextBytes: 1000000, chunkSize: 4096 };
    const archive = await zip.readZipArchive(await readFuseFile(fs, "/out.ods"), limits, signal);
    const chunks: Uint8Array[] = [];
    for (const entry of archive.entries.filter(part => part.name === "content.xml" || part.name === "styles.xml"))
      for await (const chunk of zip.decodeZipEntry(entry, limits, signal)) chunks.push(chunk);
    const xml = Buffer.concat(chunks).toString("utf8");
    // ODF overflow=false keeps the leading time field unbounded: 30/60 hours or 1800/3600 minutes.
    expect(xml.split('number:truncate-on-overflow="false"')).toHaveLength(4);
    expect(xml).toContain('<number:hours number:style="long"/>');
    expect(xml).toContain('<number:minutes number:style="long"/>');
    expect(xml).not.toContain("<number:text>[</number:text>");
    expect(xml).toContain('office:time-value="PT030H00M00S"');
    expect(xml).toContain('office:time-value="PT060H00M00S"');
    expect(input.equals(await readFuseFile(fs, "/in.xlsx"))).toBe(true);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
