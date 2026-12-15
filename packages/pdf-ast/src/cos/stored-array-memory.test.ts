import { expect, it } from "vitest";
import { createFsFromVolume, Volume } from "memfs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { PdfCosNode, PdfPixelStorage } from "../ast.js";
import { readStoredItems } from "../content/stored-record.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfFileSource } from "../source.js";
import { parseCosRangeValue } from "./range-parser.js";

// Caller backing is separate from parser admission. memfs stands in for the
// caller's file; the storage adapter retains only its handle and end offset.
function fileBacking() {
  const fs = createFsFromVolume(new Volume());
  const fd = fs.openSync("/records", "w+");
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const position = end; end += length; return position; },
    async read(position, length) {
      const bytes = new Uint8Array(length);
      expect(fs.readSync(fd, bytes, 0, length, position)).toBe(length);
      return bytes;
    },
    async write(position, bytes) { expect(fs.writeSync(fd, bytes, 0, bytes.length, position)).toBe(bytes.length); }
  };
  return { storage, close() { fs.closeSync(fd); } };
}

it("retires 10,000 stored array values within a 1 MiB caller allowance", async () => {
  const fs = createMemoryFuseFileSystem(), backing = fileBacking();
  const memoryBudget = new PdfMemoryBudget(1024 * 1024);
  await writeFuseFile(fs, "/value", new TextEncoder().encode("[" + "123 ".repeat(10000) + "]"));
  const source = await PdfFileSource.open(fs, "/value", { chunkBytes: 4096, cacheBytes: 4096, memoryBudget });
  try {
    const { value } = await parseCosRangeValue(source, 0, { arrayStorage: backing.storage, storeRootArray: true, compactNumbers: true });
    expect(value).toMatchObject({ kind: "array", items: [], storedItems: { length: 10000 } });
    expect(memoryBudget.liveBytes).toBeGreaterThan(0);
    expect(memoryBudget.liveBytes).toBeLessThan(32768);
    let count = 0;
    if (value?.kind !== "array" || !value.storedItems) throw new Error("Missing backed array");
    for await (const item of readStoredItems<PdfCosNode>(value.storedItems)) {
      expect(item).toMatchObject({ kind: "number", value: 123, raw: "123" });
      count++;
    }
    expect(count).toBe(10000);
  } finally { await source.close(); backing.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("retires nested arrays and resident descendants only after their backing writes", async () => {
  const fs = createMemoryFuseFileSystem(), backing = fileBacking();
  const memoryBudget = new PdfMemoryBudget(1024 * 1024);
  const item = "[123 7 0 R /Name (payload) << /Key [4 5] >>] ";
  await writeFuseFile(fs, "/value", new TextEncoder().encode("[" + item.repeat(1000) + "]"));
  const source = await PdfFileSource.open(fs, "/value", { chunkBytes: 4096, memoryBudget });
  try {
    const { value } = await parseCosRangeValue(source, 0, { arrayStorage: backing.storage, storeRootArray: true });
    if (value?.kind !== "array" || !value.storedItems) throw new Error("Missing backed array");
    expect(memoryBudget.liveBytes).toBeLessThan(32768);
    let count = 0;
    for await (const nested of readStoredItems<PdfCosNode>(value.storedItems)) {
      if (nested.kind !== "array" || !nested.storedItems) throw new Error("Missing nested backing");
      const items = [];
      for await (const node of readStoredItems<PdfCosNode>(nested.storedItems)) items.push(node);
      expect(items).toMatchObject([
        { kind: "number", value: 123 }, { kind: "ref", objectNumber: 7, generationNumber: 0 },
        { kind: "name", decoded: "Name" }, { kind: "string", bytes: new TextEncoder().encode("payload") },
        { kind: "dict", entries: [{ key: { decoded: "Key" }, value: { kind: "array", items: [{ value: 4 }, { value: 5 }] } }] }
      ]);
      count++;
    }
    expect(count).toBe(1000);
  } finally { await source.close(); backing.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("keeps resident siblings and earlier returned values admitted", async () => {
  const fs = createMemoryFuseFileSystem(), backing = fileBacking();
  const memoryBudget = new PdfMemoryBudget(1024 * 1024);
  await writeFuseFile(fs, "/value", new TextEncoder().encode("<< /Keep [" + "456 ".repeat(100) + "] /Stored [" + "123 ".repeat(1000) + "] /Tail (keep) >>"));
  const source = await PdfFileSource.open(fs, "/value", { chunkBytes: 4096, memoryBudget });
  try {
    const retained = [];
    for (let i = 0; i < 3; i++) {
      retained.push((await parseCosRangeValue(source, 0, { arrayStorage: backing.storage, storedArrayKeys: ["Stored"], compactNumbers: true })).value);
      expect(memoryBudget.liveBytes).toBeGreaterThan(25600 * (i + 1));
      expect(memoryBudget.liveBytes).toBeLessThan(40000 * (i + 1));
    }
    for (const value of retained) {
      if (value?.kind !== "dict") throw new Error("Missing dictionary");
      const keep = value.entries[0]!.value;
      if (keep.kind !== "array") throw new Error("Missing resident array");
      expect(keep.items).toHaveLength(100);
      expect(keep.items.every(node => node.kind === "number" && node.value === 456)).toBe(true);
      expect(value.entries[1]!.value).toMatchObject({ kind: "array", items: [], storedItems: { length: 1000 } });
      expect(value.entries[2]!.value).toMatchObject({ kind: "string", bytes: new TextEncoder().encode("keep") });
    }
  } finally { await source.close(); backing.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("honors a held shared allowance and releases failed parser allocations before retrying", async () => {
  const fs = createMemoryFuseFileSystem(), backing = fileBacking();
  const parent = new PdfMemoryBudget(128 * 1024), memoryBudget = new PdfMemoryBudget(1024 * 1024, parent);
  const releaseHeld = parent.reserve(120 * 1024);
  await writeFuseFile(fs, "/value", new TextEncoder().encode("[" + "123 ".repeat(1000) + "]"));
  const source = await PdfFileSource.open(fs, "/value", { chunkBytes: 4096, memoryBudget });
  try {
    const options = { arrayStorage: backing.storage, storeRootArray: true, compactNumbers: true };
    await expect(parseCosRangeValue(source, 0, options)).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(memoryBudget.liveBytes).toBeLessThanOrEqual(4096);
    expect(parent.liveBytes).toBe(120 * 1024 + memoryBudget.liveBytes);
    releaseHeld();
    const releaseOther = parent.reserve(64 * 1024);
    try {
      const { value } = await parseCosRangeValue(source, 0, options);
      expect(value).toMatchObject({ kind: "array", items: [], storedItems: { length: 1000 } });
      expect(parent.liveBytes).toBe(64 * 1024 + memoryBudget.liveBytes);
    } finally { releaseOther(); }
  } finally { releaseHeld(); await source.close(); backing.close(); await fs.destroy(); }
  expect(parent.liveBytes).toBe(0);
});

it.each(["allocate", "write", "cancel"])("retires failed backed items on %s without retiring a previously returned AST", async failureAt => {
  const fs = createMemoryFuseFileSystem(), backing = fileBacking();
  const memoryBudget = new PdfMemoryBudget(1024 * 1024), controller = new AbortController();
  const text = "[" + "123 ".repeat(100) + "]";
  await writeFuseFile(fs, "/value", new TextEncoder().encode(text));
  const source = await PdfFileSource.open(fs, "/value", { chunkBytes: 4096, memoryBudget });
  try {
    const retained = (await parseCosRangeValue(source, 0)).value;
    const before = memoryBudget.liveBytes, reason = new Error("backing stopped");
    let allocations = 0, writes = 0, seen: unknown;
    const storage: PdfPixelStorage = {
      ...backing.storage,
      allocate(length) {
        if (++allocations === 10 && failureAt === "allocate") throw reason;
        return backing.storage.allocate(length);
      },
      async write(position, bytes) {
        if (++writes === 10) {
          expect(memoryBudget.liveBytes).toBeGreaterThan(before);
          if (failureAt === "write") throw reason;
          if (failureAt === "cancel") controller.abort(reason);
        }
        await backing.storage.write(position, bytes);
      }
    };
    await expect(parseCosRangeValue(source, 0, { arrayStorage: storage, storeRootArray: true, signal: controller.signal, onBackingError(error) { seen = error; } })).rejects.toBe(reason);
    expect(seen).toBe(reason);
    expect(memoryBudget.liveBytes).toBe(before);
    if (retained?.kind !== "array") throw new Error("Missing retained value");
    expect(retained.items).toHaveLength(100);
    expect(retained.items.every(item => item.kind === "number" && item.value === 123)).toBe(true);
  } finally { await source.close(); backing.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("retires backed dictionary entries including resident keys and nested array values", async () => {
  const fs = createMemoryFuseFileSystem(), backing = fileBacking();
  const memoryBudget = new PdfMemoryBudget(1024 * 1024);
  await writeFuseFile(fs, "/value", new TextEncoder().encode("<<" + "/Item [1 2] ".repeat(3000) + ">>"));
  const source = await PdfFileSource.open(fs, "/value", { chunkBytes: 4096, memoryBudget });
  try {
    const { value } = await parseCosRangeValue(source, 0, { dictionaryStorage: backing.storage, storeRootDictionary: true });
    if (value?.kind !== "dict" || !value.storedEntries) throw new Error("Missing backed dictionary");
    expect(value.entries).toEqual([]);
    expect(memoryBudget.liveBytes).toBeLessThan(32768);
    let count = 0;
    for await (const entry of readStoredItems(value.storedEntries)) {
      expect(entry).toMatchObject({ key: { decoded: "Item" }, value: { kind: "array", items: [{ value: 1 }, { value: 2 }] } });
      count++;
    }
    expect(count).toBe(3000);
  } finally { await source.close(); backing.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});

it("continues to admit a large token while its backing record is still being parsed", async () => {
  const fs = createMemoryFuseFileSystem(), backing = fileBacking();
  const memoryBudget = new PdfMemoryBudget(32768);
  await writeFuseFile(fs, "/value", new TextEncoder().encode("[(" + "payload".repeat(10000) + ")]"));
  const source = await PdfFileSource.open(fs, "/value", { chunkBytes: 4096, memoryBudget });
  try {
    await expect(parseCosRangeValue(source, 0, { arrayStorage: backing.storage, storeRootArray: true })).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(memoryBudget.liveBytes).toBeLessThanOrEqual(4096);
  } finally { await source.close(); backing.close(); await fs.destroy(); }
  expect(memoryBudget.liveBytes).toBe(0);
});
