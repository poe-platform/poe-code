import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { odsFormat } from "./formats/ods.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("exports scalar XLSX conditionals through the published ODS writer and recalculates their typed results", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const cleanups: (() => void | Promise<void>)[] = [];
  const input = await readFile(new URL("../../spreadsheet-format-ods/src/fixtures/conditionals/scalar.xlsx", import.meta.url));
  await writeFuseFile(fs, "/input.xlsx", input);
  try {
    for (const args of [
      ["--recalc", "input.xlsx", "bridge.ods"],
      ["--recalc", "bridge.ods", "roundtrip.xlsx"]
    ]) {
      const errors: string[] = [];
      const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs, signal,
        ...createCommandArguments(args), stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
    }
    const xml = new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/bridge.ods")).get("content.xml"));
    expect(xml).not.toContain("ORG.GNUMERIC.EXCEL.IF");
    expect(xml.split('table:formula="of:=IF(')).toHaveLength(10);
    expect(xml.split('table:formula="of:=IFERROR(')).toHaveLength(8);
    expect(xml).toContain('table:formula="of:=IF(TRUE();;99)"');
    expect(xml).toContain('table:formula="of:=IF(FALSE();99)"');
    const roundtrip = read(await readFuseFile(fs, "/roundtrip.xlsx"));
    const sheet = roundtrip.Sheets[roundtrip.SheetNames[0]!]!;
    const expected = [11, 12, 13, "東京", 5, true, "00123", false, 0, "fallback", 17, 5, 19, "00123", false, 3, "flag"];
    expect(expected.map((_, row) => {
      const cell = sheet[`J${row + 1}`]!;
      return [cell.t, cell.v];
    })).toEqual(expected.map(value => [typeof value === "number" ? "n" : typeof value === "boolean" ? "b" : "s", value]));
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(new Uint8Array(input));
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
