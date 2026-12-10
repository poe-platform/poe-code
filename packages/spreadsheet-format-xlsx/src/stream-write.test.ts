import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createEngine, defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createXlsxWriter } from "@poe-code/xlsx-ast";
import * as xmlSupport from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { xlsxFormat } from "./index.js";

vi.mock("@poe-code/spreadsheet-engine/codecs/xlsx-write-support", async importOriginal => ({ ...await importOriginal<typeof xmlSupport>() }));

it.each(["2006", "2008"] as const)("publishes XLSX %s using caller-backed ZIP records and bounded output", async edition => {
  const fs = createMemoryFuseFileSystem(), write = fs.write!.bind(fs), release = fs.release.bind(fs);
  let written = 0, largestWrite = 0, closed = 0, pendingBytes = 0;
  expect(fs).not.toHaveProperty("readFile");
  expect(fs).not.toHaveProperty("writeFile");
  vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    const bytes = args[3];
    pendingBytes += bytes.length; expect(pendingBytes).toBeLessThanOrEqual(16384);
    written += bytes.length; largestWrite = Math.max(largestWrite, bytes.length);
    try { await Promise.resolve(); return await write(...args); }
    finally { pendingBytes -= bytes.length; }
  });
  vi.spyOn(fs, "release").mockImplementation(async (...args) => { closed++; await release(...args); });
  const array = vi.fn(() => { throw new Error("buffered writer"); });
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 },
    formats: [{ ...xlsxFormat, services: xlsxFormat.services.map(codec => codec.direction === "write" ? { ...codec, write: array } : codec) }] });
  const signal = new AbortController().signal;
  const raw = { sheets: [{ id: "s", name: "Data", cells: Array.from({ length: 800 }, (_, row) => ({ row, column: 0,
    value: { kind: "string" as const, value: `shared é🦀${row % 400}` } })) }] };
  // Shared values can exceed ZIP pathname limits; no workbook limit is lowered.
  raw.sheets[0]!.cells[0]!.value.value = raw.sheets[0]!.cells[400]!.value.value = "é🦀".repeat(22000);
  raw.sheets[0]!.cells.reverse();
  const expected = await createXlsxWriter(edition)(raw, [], { signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} });
  try {
    const book = await engine.adoptWorkbook(raw, { signal }), chunks: Uint8Array[] = [];
    const keys = new Set(raw.sheets[0]!.cells.map(cell => JSON.stringify([cell.value.value, []])));
    const coordinates = new Set(raw.sheets[0]!.cells.map(cell => `${cell.row}:${cell.column}`));
    const set = Map.prototype.set;
    const stringMaps = vi.spyOn(Map.prototype, "set").mockImplementation(function(this: Map<unknown, unknown>, key, value) {
      if (typeof key === "string" && keys.has(key)) throw new Error("resident shared-string index");
      if (typeof key === "string" && coordinates.has(key) && value && typeof value === "object" && "row" in value) throw new Error("resident coordinate index");
      return set.call(this, key, value);
    });
    const createXml = xmlSupport.createXlsxXml;
    const containers = vi.spyOn(xmlSupport, "createXlsxXml").mockImplementation(context => {
      const writer = createXml(context);
      return { ...writer, element(name, ...args) {
        if (["row", "sheetData", "worksheet", "sst"].includes(name)) throw new Error("buffered XML container: " + name);
        return writer.element(name, ...args);
      } };
    });
    const encode = TextEncoder.prototype.encode;
    const encoding = vi.spyOn(TextEncoder.prototype, "encode").mockImplementation(function(this: TextEncoder, text) {
      expect(text?.length ?? 0).toBeLessThanOrEqual(16384);
      return encode.call(this, text);
    });
    try {
      await engine.writeWorkbook(book, { kind: "stream", sink: { async write(bytes) {
        expect(bytes.length).toBeLessThanOrEqual(16384); await Promise.resolve(); chunks.push(bytes.slice());
      } } }, { exportType: edition === "2006" ? "Gnumeric_Excel:xlsx" : "Gnumeric_Excel:xlsx2" }, { signal });
    } finally { encoding.mockRestore(); containers.mockRestore(); stringMaps.mockRestore(); }
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(expected)); expect(chunks.length).toBeGreaterThan(1);
    expect(array).not.toHaveBeenCalled(); expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThan(800 * 16384); expect(pendingBytes).toBe(0); expect(largestWrite).toBeLessThanOrEqual(16384);
    expect(closed).toBe(1); expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await engine.dispose(); }
});

it.each(["write", "read", "sink", "cancel"])("releases XLSX staging and preserves the %s failure", async mode => {
  const fs = createMemoryFuseFileSystem(), release = fs.release.bind(fs), controller = new AbortController(), reason = new Error(mode);
  let closed = 0;
  vi.spyOn(fs, "release").mockImplementation(async (...args) => { closed++; await release(...args); });
  if (mode === "write") vi.spyOn(fs, "write").mockRejectedValue(reason);
  if (mode === "read") vi.spyOn(fs, "read").mockRejectedValue(reason);
  const engine = createEngine({ workingFiles: { fs, directory: "/", cacheBytes: 16384 }, formats: [xlsxFormat] });
  const raw = { sheets: [{ id: "s", name: "Data", cells: Array.from({ length: 800 }, (_, row) => ({ row, column: 0,
    value: { kind: "string" as const, value: row % 3 === 0 ? "shared é🦀" : `row${row}:${Math.imul(row + 1, 2654435761) >>> 0}` } })) }] };
  try {
    const book = await engine.adoptWorkbook(raw, { signal: controller.signal });
    await expect(engine.writeWorkbook(book, { kind: "stream", sink: { async write() {
      if (mode === "sink") throw reason;
      if (mode === "cancel") controller.abort(reason);
    } } }, { exportType: "Gnumeric_Excel:xlsx" }, { signal: controller.signal })).rejects.toBe(reason);
    expect(closed).toBe(1); expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await engine.dispose(); }
});
