import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createZipCodec } from "@poe-code/office-package";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { xlsxFormat } from "./formats/xlsx.js";

vi.hoisted(() => vi.resetModules());

vi.mock("@poe-code/spreadsheet-format-xlsx", () => import(new URL("../../spreadsheet-format-xlsx/src/index.ts", import.meta.url).href));
vi.mock("../../spreadsheet-format-xlsx/src/xlsx.js", () => import(new URL("../../xlsx-ast/src/xlsx.ts", import.meta.url).href));

for (const name of ["escaped-name", "escaped-percent"]) for (const recalc of [false, true]) for (const explicit of [false, true]) {
  it(`converts ${name} with native values (recalc=${recalc}, explicit=${explicit})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`../../xlsx-ast/src/fixtures/escaped-part-names/${name}${recalc ? " cachefree" : ""}.xlsx`, import.meta.url)));
    const fs = createMemoryFuseFileSystem(), errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
    await writeFuseFile(fs, "/input.xlsx", input);
    await writeFuseFile(fs, "/output.xlsx", new TextEncoder().encode("existing output"));
    try {
      const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
        command: "ssconvert", cwd: "/", env: {}, fs,
        ...createCommandArguments([...(recalc ? ["--recalc"] : []), ...(explicit ? ["-I", "Gnumeric_Excel:xlsx"] : []), "input.xlsx", "output.xlsx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } }, registerCleanup(cleanup) { cleanups.push(cleanup); }
      });
      expect(result.exitCode, errors.join("")).toBe(0);
      expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
      // Inspect the output ZIP/XML directly rather than round-tripping through the XLSX importer.
      const parts = readZipArchiveEntries(await readFuseFile(fs, "/output.xlsx"));
      const xml = (name: string) => parseXml(new TextDecoder().decode(parts.get(name)!));
      const workbook = xml("xl/workbook.xml"), worksheet = xml("xl/worksheets/sheet1.xml");
      expect(workbook.children.find(node => node.localName === "sheets")!.children[0]!.attributes.find(a => a.localName === "name")!.value).toBe("Δ source");
      const strings = parts.has("xl/sharedStrings.xml") ? xml("xl/sharedStrings.xml").children.map(node => node.children.find(child => child.localName === "t")!.text) : [];
      const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
      const values: Record<string, string> = {};
      const formulas: Record<string, string> = {};
      for (const cell of cells) {
        const address = cell.attributes.find(a => a.localName === "r")!.value;
        const type = cell.attributes.find(a => a.localName === "t")?.value;
        const value = cell.children.find(node => node.localName === "v")?.text;
        values[address] = type === "s" ? strings[Number(value)]! : type === "inlineStr" ? cell.children.find(node => node.localName === "is")!.children.find(node => node.localName === "t")!.text : value ?? "";
        const formula = cell.children.find(node => node.localName === "f");
        if (formula) formulas[address] = formula.text;
      }
      expect(values).toEqual({ A1: "Label", B1: "Value", A2: "東京", B2: "2", A3: "emoji😀", B3: "-3.5", A4: "space % literal", B4: "8", A6: "sum", B6: "6.5", A7: "joined", B7: "東京/emoji😀" });
      expect(formulas).toEqual({ B6: "SUM(B2:B4)", B7: 'A2&"/"&A3' });
    } finally {
      for (const cleanup of cleanups.reverse()) await cleanup();
      await fs.destroy?.();
    }
  });
}

it.each(["automatic", "explicit", "budget"])("keeps input/output guards on %s rejection", async mode => {
  const original = new Uint8Array(readFileSync(new URL("../../xlsx-ast/src/fixtures/escaped-part-names/escaped-name.xlsx", import.meta.url)));
  const signal = new AbortController().signal, zip = createZipCodec();
  const limits = { maxArchiveBytes: Infinity, maxEntryBytes: Infinity, maxTotalBytes: Infinity,
    maxMembers: Infinity, maxPathBytes: Infinity, maxDepth: Infinity, maxPaxBytes: Infinity, maxTextBytes: Infinity, chunkSize: 16384 };
  const archive = await zip.readZipArchive(original, limits, signal);
  const unsafe = await zip.makeZipEntry("unused/%2f.xml", new Uint8Array(),
    { modified: new Date(0), mode: 0o100644, directory: false, symlink: false, compression: "store" }, limits, signal);
  const input = mode === "budget" ? original : await zip.writeZipArchive({ ...archive, entries: [...archive.entries, unsafe] }, limits, signal);
  const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  const guard = new TextEncoder().encode("KEEP ORIGINAL OUTPUT\n");
  await writeFuseFile(fs, "/input.xlsx", input); await writeFuseFile(fs, "/output.xlsx", guard);
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat], ...(mode === "budget" ? { limits: { workbookWork: 1 } } : {}) }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments([...(mode === "explicit" ? ["-I", "Gnumeric_Excel:xlsx"] : []), "input.xlsx", "output.xlsx"]),
      signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } }, registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode).not.toBe(0);
    expect(errors.join("")).toContain(mode === "budget" ? "limit" : mode === "explicit" ? "invalid internal relationship target" : "Unsupported file format");
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
    expect(await readFuseFile(fs, "/output.xlsx")).toEqual(guard);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await fs.destroy?.();
  }
});
