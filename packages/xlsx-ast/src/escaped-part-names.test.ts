import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createZipCodec } from "@poe-code/office-package";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { probeXlsx, readXlsx } from "./xlsx.js";

const signal = new AbortController().signal;
const context: CapabilityContext = { signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
const limits = { maxArchiveBytes: Infinity, maxEntryBytes: Infinity, maxTotalBytes: Infinity,
  maxMembers: Infinity, maxPathBytes: Infinity, maxDepth: Infinity, maxPaxBytes: Infinity,
  maxTextBytes: Infinity, chunkSize: 16384 };
const zip = createZipCodec();
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/escaped-part-names/${name}.xlsx`, import.meta.url)));

async function withSheet(part: string, target: string) {
  const parts = readZipArchiveEntries(fixture("escaped-name"));
  const original = "xl/worksheets/%E6%96%87%20sheet.xml";
  const sheet = parts.get(original)!; parts.delete(original); parts.set(part, sheet);
  for (const name of ["[Content_Types].xml", "xl/_rels/workbook.xml.rels"]) {
    const text = new TextDecoder().decode(parts.get(name)!);
    parts.set(name, new TextEncoder().encode(text.replace(name === "[Content_Types].xml" ? original : original.slice(3), name === "[Content_Types].xml" ? part : target)));
  }
  const entries = [];
  for (const [name, bytes] of parts) entries.push(await zip.makeZipEntry(name, bytes,
    { modified: new Date(0), mode: 0o100644, directory: false, symlink: false, compression: "store" }, limits, signal));
  return zip.writeZipArchive({ entries, comment: new Uint8Array() }, limits, signal);
}

// xlsxwriter inputs independently opened/recalculated by Gnumeric 1.12.56 and LibreOffice 24.2.7.
for (const retained of [false, true]) {
  async function read(bytes: Uint8Array, overrides: Partial<CapabilityContext> = {}, probe = false) {
    const fs = createMemoryFuseFileSystem(), cleanups: (() => void | Promise<void>)[] = [];
    const ctx: CapabilityContext = { ...context, ...overrides, own(close) { cleanups.push(close); },
      ...(retained ? { createWorkingStorage() { return new PagedStorage({ fs, cwd: "/", env: {}, signal: overrides.signal ?? signal }); } } : {}) };
    const input = retained ? { size: bytes.length, async read(position: number, maximum: number) { return bytes.subarray(position, position + maximum); } } : bytes;
    try { return probe ? await probeXlsx(input, ctx) : await readXlsx(input, ctx); }
    finally {
      for (const close of cleanups.reverse()) await close();
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
      await fs.destroy?.();
    }
  }

  it.each(["escaped-name", "escaped-percent"])(`reads escaped worksheet identities: %s (retained=${retained})`, async name => {
    const bytes = fixture(name), original = bytes.slice();
    expect(await read(bytes, {}, true)).toBe(true);
    expect(await read(bytes)).toMatchObject({ sheets: [{ name: "Δ source", cells: expect.arrayContaining([
      expect.objectContaining({ row: 5, column: 1, formula: "=SUM(B2:B4)", cachedResult: { kind: "number", value: 6.5 } }),
      expect.objectContaining({ row: 6, column: 1, cachedResult: { kind: "string", value: "東京/emoji😀" } })
    ]) }] });
    expect(bytes).toEqual(original);
  });

  it.each([
    ["xl/worksheets/文 sheet.xml", "worksheets/%E6%96%87%20sheet.xml"],
    ["xl/worksheets/sheet.xml", "/xl/worksheets/sheet.xml"],
    ["xl/worksheets/sheet.xml", "./worksheets/sheet.xml"],
    ["xl/worksheets/sheet.xml", "../xl/worksheets/sheet.xml"],
    ["xl/worksheets/sheet.xml", "worksheets/inner/../sheet.xml"],
    ["xl/worksheets/%252F.xml", "worksheets/%252F.xml"]
  ])(`resolves %s from %s (retained=${retained})`, async (part, target) => {
    expect(await read(await withSheet(part, target))).toMatchObject({ sheets: [{ name: "Δ source", cells: expect.arrayContaining([
      expect.objectContaining({ row: 1, column: 1, value: { kind: "number", value: 2 } })
    ]) }] });
  });

  it.each(["worksheets%2Fsheet.xml", "worksheets/%2E%2E/worksheets/sheet.xml", "../../../escape.xml"])(
    `rejects unsafe relationship %s (retained=${retained})`, async target => {
      await expect(read(await withSheet("xl/worksheets/sheet.xml", target))).rejects.toThrow(/invalid internal relationship target|relationship escapes package/);
    });

  it.each(["inputBytes", "zipEntries", "workbookWork", "workbookTextBytes"] as const)(`keeps the %s budget for escaped parts (retained=${retained})`, async budget => {
    await expect(read(fixture("escaped-name"), { limits: { ...context.limits, [budget]: 1 } })).rejects.toMatchObject({ code: "resource-limit" });
  });

  it(`preserves cancellation for escaped parts (retained=${retained})`, async () => {
    const controller = new AbortController(), reason = new Error("cancelled"); controller.abort(reason);
    await expect(read(fixture("escaped-name"), { signal: controller.signal })).rejects.toBe(reason);
  });

  it.each(["xl/worksheets/a%2fb.xml", "xl/worksheets/a%5Cb.xml", "xl/worksheets/%2e%2e/escape.xml",
    "xl/worksheets/%00.xml", "xl/worksheets/%ZZ.xml", "xl/worksheets/%C0%AF.xml"])(`rejects unsafe member %s (retained=${retained})`, async name => {
    const archive = await zip.readZipArchive(fixture("escaped-name"), limits, signal);
    const entry = archive.entries.find(entry => entry.name.includes("%E6"))!;
    const replacement = await zip.makeZipEntry(name, new Uint8Array(), { modified: new Date(0), mode: 0o100644, directory: false, symlink: false, compression: "store" }, limits, signal);
    const bytes = await zip.writeZipArchive({ ...archive, entries: archive.entries.map(item => item === entry ? replacement : item) }, limits, signal);
    expect(await read(bytes, {}, true)).toBe(false);
    await expect(read(bytes)).rejects.toThrow();
  });

  it.each(["duplicate", "symlink"])(`rejects %s members (retained=${retained})`, async mode => {
    const archive = await zip.readZipArchive(fixture("escaped-name"), limits, signal);
    const entry = archive.entries.find(entry => entry.name.includes("%E6"))!;
    const replacement = await zip.makeZipEntry(entry.name, new TextEncoder().encode("outside"), { modified: new Date(0), mode: 0o120777, directory: false, symlink: true, compression: "store" }, limits, signal);
    const entries = mode === "duplicate" ? [...archive.entries, entry] : archive.entries.map(item => item === entry ? replacement : item);
    const bytes = await zip.writeZipArchive({ ...archive, entries }, limits, signal);
    expect(await read(bytes, {}, true)).toBe(false);
    await expect(read(bytes)).rejects.toThrow();
  });
}
