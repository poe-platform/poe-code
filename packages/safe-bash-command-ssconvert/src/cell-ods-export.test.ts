import { read, utils, write } from "@e965/xlsx";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, it } from "vitest";
import { createSsconvertCommand } from "./commands.js";
import { odsFormat } from "./formats/ods.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("exports Excel CELL through the published ODS dependency with explicit blank semantics", async () => {
  const source = utils.book_new();
  utils.book_append_sheet(source, {
    B2: { t: "b", v: true },
    H1: { t: "n", f: 'CELL("row",B2)' },
    H2: { t: "n", f: 'CELL("contents",C2)' },
    H3: { t: "b", f: 'CELL("contents",B2)' },
    "!ref": "B1:H3"
  }, "Data");
  const input = new Uint8Array(write(source, { type: "buffer", bookType: "xlsx" }));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    for (const args of [["--recalc", "input.xlsx", "bridge.ods"], ["--recalc", "bridge.ods", "roundtrip.xlsx"]]) {
      const errors: string[] = [];
      const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
    }
    const entries = readZipArchiveEntries(await readFuseFile(fs, "/bridge.ods"));
    const xml = new TextDecoder().decode(entries.get("content.xml")!);
    expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.CELL");
    expect(xml).toContain('of:=CELL(&quot;row&quot;;[.B2])');
    expect(xml).toContain('IF(ISBLANK([.C2]);0;CELL(&quot;contents&quot;;[.C2]))');
    const saved = read(await readFuseFile(fs, "/roundtrip.xlsx"));
    expect(saved.Sheets.Data!.H1).toMatchObject({ t: "n", v: 2 });
    expect(saved.Sheets.Data!.H2).toMatchObject({ t: "n", v: 0 });
    expect(saved.Sheets.Data!.H3).toMatchObject({ t: "b", v: true });
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
