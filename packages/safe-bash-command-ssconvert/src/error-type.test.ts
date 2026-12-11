import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

const input = new Uint8Array(await readFile(new URL("../../xlsx-ast/src/fixtures/error-type.xlsx", import.meta.url)));

it.each(["Gnumeric_Excel:xlsx", "Gnumeric_Excel:xlsx2"])("recalculates literal rich-error ERROR.TYPE formulas with %s", async exportType => {
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  await writeFuseFile(fs, "/input.xlsx", input);
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "--export-type", exportType, "input.xlsx", "saved.xlsx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/saved.xlsx"));
    const sheet = parseXml(new TextDecoder().decode(parts.get("xl/worksheets/sheet1.xml")));
    const cells = sheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
    const cell = (address: string) => cells.find(node => node.attributes.some(a => a.localName === "r" && a.value === address))!;
    for (const [row, code] of [[3, "3"], [8, "14"], [14, "9"]] as const) {
      expect(cell(`B${row}`).children.find(node => node.localName === "f")!.text).toBe(`ERROR.TYPE(A${row})`);
      expect(cell(`B${row}`).children.find(node => node.localName === "v")!.text).toBe(code);
      expect(cell(`A${row}`).children.find(node => node.localName === "v")!.text).toBe("#VALUE!");
    }
    expect(cell("A8").attributes.find(a => a.localName === "vm")?.value).toBe("1");
    expect(cell("A14").attributes.find(a => a.localName === "vm")?.value).toBe("2");
    expect(cell("A3").attributes.find(a => a.localName === "vm")).toBeUndefined();
    const original = readZipArchiveEntries(input);
    expect(parseXml(new TextDecoder().decode(parts.get("xl/metadata.xml"))).children)
      .toEqual(parseXml(new TextDecoder().decode(original.get("xl/metadata.xml"))).children);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
