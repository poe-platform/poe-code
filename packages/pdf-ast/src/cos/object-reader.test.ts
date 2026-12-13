import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import {readFuseDirectory} from '@poe-code/safe-fs/runtime-core';
import {rangeFileSystem,anonymousFileSystem,trackAnonymousFiles} from '../../testing/fuse.js';
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { dictGet, type PdfXRefEntry } from "../ast.js";
import { PdfError } from "../errors.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { openPdfCrossReference } from "./cross-reference.js";
import { PdfObjectIndex } from "./object-index.js";
import { PdfObjectReader, openPdfObjectReader } from "./object-reader.js";
import { readFileSync } from "node:fs";
import { decodeStreamObject } from "./filters.js";

afterEach(() => vi.restoreAllMocks());

const encode = (s: string) => new TextEncoder().encode(s);
async function fixture(text: string, entries: PdfXRefEntry[], options = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", encode(text));
  const readFile = vi.fn(async () => { throw new Error("whole read forbidden"); });
  const bytes = encode(text);
  const scratch = new Uint8Array(7);
  const input = rangeFileSystem(()=>(bytes.length),async (offset: number, length: number) => { const part = bytes.subarray(offset, offset + length); scratch.set(part); return scratch.subarray(0, part.length); },async () => {});
  const source = await PdfFileSource.open(input, "/input", { chunkBytes: 7, cacheBytes: 14 });
  const live = trackAnonymousFiles(fs);
  const storage = { fs: fs, directory: "/scratch" };
  const index = await PdfObjectIndex.build(entries, storage, { chunkBytes: 32, cacheBytes: 32, runEntries: 2 });
  const reader = new PdfObjectReader(source, index, storage, { chunkBytes: 16, cacheBytes: 32, ...options });
  return { fs:fs, live, source, index, reader, readFile, async close() { await reader.close(); await index.close(); await source.close(); expect(live.size).toBe(0); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); } };
}
const plain = (objectNumber: number, offset = 0): PdfXRefEntry => ({ objectNumber, type: "uncompressed", offset });
const compressed = (objectNumber: number, indexInStream: number): PdfXRefEntry => ({ objectNumber, type: "compressed", objectStreamNumber: 10, indexInStream });
function objectStream(body = "1 0 2 5 <<>> [1 0 R]", count = 2, first = 8) {
  return `10 0 obj << /Type /ObjStm /N ${count} /First ${first} /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj`;
}

describe("range-backed PDF object reader", () => {
  it("keeps resident object-stream buffers charged until reader close", async () => {
    const memoryBudget = new PdfMemoryBudget(512);
    const f = await fixture(objectStream("1 0 <<>>", 1, 4), [plain(10), compressed(1, 0)],
      { chunkBytes: 64, cacheBytes: 64, memoryBudget });
    try {
      expect((await f.reader.get(1))?.value.kind).toBe("dict");
      expect(memoryBudget.liveBytes).toBe(80);
      expect((await f.reader.get(1))?.value.kind).toBe("dict");
      expect(memoryBudget.liveBytes).toBe(80);
    } finally { await f.close(); }
    expect(memoryBudget.liveBytes).toBe(0);
  });

  it("releases object-stream working buffers when header parsing fails", async () => {
    const memoryBudget = new PdfMemoryBudget(512);
    const f = await fixture(objectStream("x 0 <<>>", 1, 4), [plain(10), compressed(1, 0)],
      { chunkBytes: 64, cacheBytes: 64, memoryBudget });
    try { await expect(f.reader.get(1)).rejects.toThrow("Invalid object stream header"); }
    finally { await f.close(); }
    expect(memoryBudget.liveBytes).toBe(0);
  });

  it("shares resident object-stream memory across readers", async () => {
    const memoryBudget = new PdfMemoryBudget(160);
    const text = objectStream("1 0 <<>>", 1, 4), entries = [plain(10), compressed(1, 0)];
    const options = { chunkBytes: 64, cacheBytes: 64, memoryBudget };
    const first = await fixture(text, entries, options), second = await fixture(text, entries, options);
    try {
      expect((await first.reader.get(1))?.value.kind).toBe("dict");
      await expect(second.reader.get(1)).rejects.toThrow("PDF working-memory");
      expect(memoryBudget.liveBytes).toBe(80);
      await first.reader.close();
      expect((await second.reader.get(1))?.value.kind).toBe("dict");
    } finally { await first.close(); await second.close(); }
    expect(memoryBudget.liveBytes).toBe(0);
  });

  it("spills object streams while retaining only charged working windows", async () => {
    const memoryBudget = new PdfMemoryBudget(4096);
    const f = await fixture(objectStream(), [plain(10), compressed(1, 0), compressed(2, 1)], { memoryBudget });
    try {
      expect((await f.reader.get(1))?.value.kind).toBe("dict");
      expect((await f.reader.get(2))?.value.kind).toBe("array");
      expect(f.live.size).toBeGreaterThan(0);
      expect(memoryBudget.liveBytes).toBeGreaterThan(0);
      expect(memoryBudget.liveBytes).toBeLessThan(4096);
    } finally { await f.close(); }
    expect(memoryBudget.liveBytes).toBe(0);
  });

  it("selects native image payloads per call without changing subsequent decoding", async () => {
    const f = await fixture("1 0 obj << /Filter [/ASCIIHexDecode /DCTDecode /Unsupported] /Length 13 >>\nstream\nFFD81117FFD9>\nendstream\nendobj", [plain(1)]);
    const result: number[] = [];
    for await (const chunk of f.reader.decodeStream(1, 0, { stopBeforeImageCodec: true })) result.push(...chunk);
    expect(result).toEqual([255, 216, 17, 23, 255, 217]);
    await expect(f.reader.decodeStream(1).next()).rejects.toThrow("Unsupported");
    expect(f.readFile).not.toHaveBeenCalled();
    await f.close();
  });
  it.each(["decode", "compressed", "length", "filter"])("preserves selected value backing during %s stream lookup", async mode => {
    const bytes = new Uint8Array(2_000_000);
    let end = 0, largest = 0;
    const backing = {
      allocate(length: number) { const position = end; end += length; return position; },
      async read(position: number, length: number) { return bytes.subarray(position, position + length); },
      async write(position: number, chunk: Uint8Array) { largest = Math.max(largest, chunk.length); bytes.set(chunk, position); }
    };
    const resources = "/Resources << /Font << /F << /Widths [" + "500 ".repeat(1024) + "] >> >> >> /ActualText (" + "text ".repeat(1024) + ")";
    const body = "1 0 <<>>", payload = mode === "filter" ? "68656c6c6f>" : "hello";
    const first = mode === "compressed"
      ? `10 0 obj << /Type /ObjStm /N 1 /First 4 /Length ${body.length} ${resources} >>\nstream\n${body}\nendstream\nendobj`
      : `1 0 obj << /Length ${mode === "length" ? "2 0 R" : payload.length} ${mode === "filter" ? "/Filter [/ASCIIHexDecode]" : ""} ${mode === "length" ? "" : resources} >>\nstream\n${payload}\nendstream\nendobj\n`;
    // An invalid stream-valued Length is still parsed before the parent's
    // endstream fallback; its resources must not bypass the backing policy.
    const text = first + (mode === "length" ? `2 0 obj << /Length 1 ${resources} >>\nstream\nx\nendstream\nendobj` : "");
    const f = await fixture(text, mode === "compressed" ? [compressed(1, 0), plain(10)] : [plain(1), ...(mode === "length" ? [plain(2, first.length)] : [])],
      { valueArrays: { arrayStorage: backing, storedArrayKeys: ["Widths", "Filter"], stringStorage: backing, storedStringKeys: ["ActualText"] } });
    try {
      if (mode === "compressed") expect((await f.reader.get(1))?.value.kind).toBe("dict");
      else {
        let result = "";
        for await (const chunk of f.reader.decodeStream(1)) result += new TextDecoder().decode(chunk);
        expect(result).toBe("hello");
      }
      expect(end).toBeGreaterThan(5120);
      expect(largest).toBeLessThanOrEqual(4096);
    } finally { await f.close(); }
  });

  it("preserves a nested backing failure through outer stream recovery and allows a later read", async () => {
    const first = "1 0 obj << /Length 2 0 R >>\nstream\nhello\nendstream\nendobj\n";
    const text = first + "2 0 obj << /Length 1 /Widths [500] >>\nstream\nx\nendstream\nendobj";
    const failure = new PdfError("E_PARSE", "caller backing failed");
    let fail = true, end = 0;
    const bytes = new Uint8Array(4096), backing = {
      allocate(length: number) { const position = end; end += length; return position; },
      async read(position: number, length: number) { return bytes.subarray(position, position + length); },
      async write(position: number, chunk: Uint8Array) { if (fail) { fail = false; throw failure; } bytes.set(chunk, position); }
    };
    const f = await fixture(text, [plain(1), plain(2, first.length)], { recovery: "repair", valueArrays: { arrayStorage: backing, storedArrayKeys: ["Widths"] } });
    try {
      await expect(f.reader.decodeStream(1).next()).rejects.toBe(failure);
      let result = "";
      for await (const chunk of f.reader.decodeStream(1)) result += new TextDecoder().decode(chunk);
      expect(result).toBe("hello");
    } finally { await f.close(); }
  });

  it.each(["catalog", "trailer"])("preserves caller backing failures during %s bootstrap recovery", async location => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    const objects = [
      `1 0 obj << /Type /Catalog /Pages 2 0 R ${location === "catalog" ? "/Widths [500]" : ""} >> endobj\n`,
      "2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n"
    ];
    let text = "%PDF-1.7\n";
    const offsets = objects.map(object => { const offset = text.length; text += object; return offset; });
    const xref = text.length;
    text += `xref\n0 3\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 3 /Root 1 0 R ${location === "trailer" ? "/Widths [500]" : ""} >>\nstartxref\n${xref}\n%%EOF`;
    await writeFuseFile(fs, "/input", encode(text));
    const source = await PdfFileSource.open(fs, "/input");
    const failure = new PdfError("E_PARSE", "caller metadata backing unavailable");
    let failed = false, end = 0;
    const bytes = new Uint8Array(4096);
    const backing = {
      allocate(length: number) { const position = end; end += length; return position; },
      async read(position: number, length: number) { return bytes.slice(position, position + length); },
      async write(position: number, chunk: Uint8Array) {
        if (!failed) { failed = true; throw failure; }
        bytes.set(chunk, position);
      }
    };
    const arrays = { arrayStorage: backing, storedArrayKeys: ["Widths"] };
    const options = { recovery: "repair" as const, valueArrays: arrays, xref: arrays };
    try {
      let opened: Awaited<ReturnType<typeof openPdfObjectReader>> | undefined;
      try {
        await expect(openPdfObjectReader(source, { fs: fs, directory: "/scratch" }, options).then(value => { opened = value; })).rejects.toBe(failure);
      } finally { await opened?.close(); }
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      // A separate caller retry can succeed; recovery must not retry a failed capability itself.
      opened = await openPdfObjectReader(source, { fs: fs, directory: "/scratch" }, options);
      await opened.close();
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { await source.close(); }
  });

  it("loads only requested objects and retains stream ranges", async () => {
    const first = "1 0 obj << /Length 3 0 R >>\nstream\nhello\nendstream\nendobj\n";
    const f = await fixture(first + "3 0 obj 5 endobj", [plain(1), plain(3, first.length)]);
    expect(await f.reader.get(2)).toBeUndefined();
    const object = await f.reader.get(1);
    expect(object?.value.kind).toBe("dict");
    expect(object?.stream && object.stream.end - object.stream.start).toBe(5);
    expect(f.readFile).not.toHaveBeenCalled();
    await f.reader.close();
    expect((await f.source.read(0, 1))[0]).toBe(49);
    await expect(f.reader.get(1)).rejects.toThrow("closed");
    await f.close();
  });

  it("validates xref identities and generations", async () => {
    const f = await fixture("2 0 obj null endobj", [plain(1), plain(2)]);
    await expect(f.reader.get(1)).rejects.toThrow("identity");
    expect(await f.reader.get(2, 1)).toBeUndefined();
    await f.close();
  });

  it("reads compressed objects by ordinal from caller-backed header records", async () => {
    const f = await fixture(objectStream(), [plain(10), compressed(1, 0), compressed(2, 1), compressed(3, 1)]);
    const second = await f.reader.get(2);
    expect(second?.value).toMatchObject({ kind: "array", items: [{ kind: "ref", objectNumber: 1 }] });
    expect((await f.reader.get(1))?.value).toMatchObject({ kind: "dict", entries: [] });
    await expect(f.reader.get(3)).rejects.toThrow("identity");
    expect(f.readFile).not.toHaveBeenCalled();
    await f.close();
  });

  it("batches repeated compressed-object lookups into checked staging pages", async () => {
    const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" };
    await writeFuseFile(fs, "/input", encode(objectStream()));
    const source = await PdfFileSource.open(fs, "/input");
    const index = await PdfObjectIndex.build([plain(10), compressed(1, 0), compressed(2, 1)], storage);
    const controller = new AbortController();
    const reader = new PdfObjectReader(source, index, storage, { chunkBytes: 64, cacheBytes: 64, signal: controller.signal });
    try {
      await reader.get(1);
      await reader.get(2);
      const stats = vi.spyOn(fs, "getattr"), reads = vi.spyOn(fs, "read");
      for (let i = 0; i < 100; i++) {
        expect((await reader.get(1))?.value).toMatchObject({ kind: "dict", entries: [] });
        expect((await reader.get(2))?.value).toMatchObject({ kind: "array", items: [{ kind: "ref", objectNumber: 1 }] });
      }
      expect(stats.mock.calls.length).toBe(0);
      expect(reads.mock.calls.length).toBe(0);
      const failure = new Error("cancel cached object lookup");
      controller.abort(failure);
      await expect(reader.get(1)).rejects.toBe(failure);
      await expect(index.get(1, controller.signal)).rejects.toBe(failure);
      await reader.close();
      await index.close();
      await expect(reader.get(1)).rejects.toThrow("closed");
      await expect(index.get(1)).rejects.toThrow("closed");
    } finally { await reader.close(); await index.close(); await source.close(); await fs.destroy(); }
  });

  it("preserves generated compressed document values", async () => {
    const doc = PdfDocument.create(); doc.addPage().drawText("lazy objects", { x: 20, y: 30 });
    const bytes = doc.save({ objectStreams: "generate" });
    const expected = PdfDocument.load(bytes).cos;
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
    const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 31, cacheBytes: 62 });
    const storage = { fs: fs, directory: "/scratch" };
    const xref = await openPdfCrossReference(source, storage);
    const reader = new PdfObjectReader(source, xref.index, storage);
    const root = await reader.get(xref.rootRef.objectNumber);
    expect(root?.value.kind).toBe("dict");
    if (root?.value.kind === "dict") expect(dictGet(root.value, "Type")).toMatchObject({ decoded: "Catalog" });
    for (const entry of expected.revisions[0]!.entries.values()) {
      if (entry.type === "compressed") expect((await reader.get(entry.objectNumber))?.objectNumber).toBe(entry.objectNumber);
    }
    await reader.close(); await xref.index.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });

  it.each([
    ["1 0 2 0 <<>>", 2, 8],
    ["1 0 2 99 <<>>", 2, 9],
    ["1 0 <<>>", 2, 4],
  ])("cleans malformed object-stream header staging (%s)", async (body, count, first) => {
    const f = await fixture(objectStream(body, count, first), [plain(10), compressed(1, 0)]);
    const before = await readFuseDirectory(f.fs,"/scratch");
    await expect(f.reader.get(1)).rejects.toBeDefined();
    expect(await readFuseDirectory(f.fs,"/scratch")).toEqual(before);
    await f.close();
  });

  it("does not parse a compressed value past its next member", async () => {
    const f = await fixture(objectStream("1 0 2 2 [ 42 ]"), [plain(10), compressed(1, 0)]);
    await expect(f.reader.get(1)).rejects.toThrow();
    await f.close();
  });

  it("charges combined decoded data and header storage before writes", async () => {
    const f = await fixture(objectStream(), [plain(10), compressed(1, 0)], { maxStagingBytes: 40 });
    const before = await readFuseDirectory(f.fs,"/scratch");
    await expect(f.reader.get(1)).rejects.toThrow("limit");
    expect(await readFuseDirectory(f.fs,"/scratch")).toEqual(before);
    await f.close();
  });

  it("bounds indirect length cycles", async () => {
    const f = await fixture("1 0 obj << /Length 1 0 R >>\nstream\na\nendstream\nendobj", [plain(1)]);
    await expect(f.reader.get(1)).rejects.toThrow("cycle");
    await f.close();
  });

  it("keeps invalid indirect stream-length chains out of resident recursion", async () => {
    let text = "";
    const entries: PdfXRefEntry[] = [];
    for (let number = 1; number <= 256; number++) {
      entries.push(plain(number, text.length));
      text += `${number} 0 obj << /Length ${number + 1} 0 R >>\nstream\nhello\nendstream\nendobj\n`;
    }
    entries.push(plain(257, text.length));
    text += "257 0 obj 5 endobj";
    const f = await fixture(text, entries, { maxRecursionDepth: Infinity });
    const add = Set.prototype.add;
    let peak = 0;
    Set.prototype.add = function<T>(this: Set<T>, value: T): Set<T> {
      const result = add.call(this, value) as Set<T>;
      peak = Math.max(peak, this.size);
      return result;
    };
    try {
      let result = "";
      for await (const chunk of f.reader.decodeStream(1)) result += new TextDecoder().decode(chunk);
      expect(result).toBe("hello");
      expect(peak).toBeLessThanOrEqual(64);
    } finally { Set.prototype.add = add; await f.close(); }
  });

  it.each(["cycle", "depth", "staging", "write", "cancel"])("cleans indirect length traversal after %s failure", async mode => {
  // Force actual index spills while keeping the generated fixture small.
  const build = PdfObjectIndex.build;
  vi.spyOn(PdfObjectIndex, "build").mockImplementation((input, storage, options) =>
    build(input, storage, { ...options, chunkBytes: Math.min(options?.chunkBytes ?? 64, 64) }));

    let text = "";
    const entries: PdfXRefEntry[] = [], abort = new AbortController();
    for (let number = 1; number <= 130; number++) {
      entries.push(plain(number, text.length));
      text += `${number} 0 obj << /Length ${number === 130 ? 2 : number + 1} 0 R >>\nstream\nhello\nendstream\nendobj\n`;
    }
    const f = await fixture(text, entries, { maxRecursionDepth: mode === "depth" ? 100 : Infinity,
      maxTraversalStagingBytes: mode === "staging" ? 0 : Infinity, recovery: mode === "write" ? "repair" : "strict", signal: abort.signal });
    const before = await readFuseDirectory(f.fs,"/scratch"), failure = new PdfError("E_PARSE", "caller length backing failed");
    const write = f.fs.write!.bind(f.fs);
    const spy = vi.spyOn(f.fs, "write").mockImplementation(async (...args) => {
      if (mode === "write") throw failure;
      const count=await write(...args);if(mode==="cancel")abort.abort(failure);return count;
    });
    try {
      if (mode === "write" || mode === "cancel") await expect(f.reader.get(1)).rejects.toBe(failure);
      else await expect(f.reader.get(1)).rejects.toThrow(mode === "staging" ? "limit" : mode);
      expect(await readFuseDirectory(f.fs,"/scratch")).toEqual(before);
      if (mode === "write") {
        spy.mockRestore();
        // A new caller operation must not inherit a failed traversal's active path.
        await expect(f.reader.get(999)).resolves.toBeUndefined();
      }
    } finally { spy.mockRestore(); await f.close(); }
  });

  it("awaits caller-backed length cleanup before cancellation settles", async () => {
  // Force actual index spills while keeping the generated fixture small.
  const build = PdfObjectIndex.build;
  vi.spyOn(PdfObjectIndex, "build").mockImplementation((input, storage, options) =>
    build(input, storage, { ...options, chunkBytes: Math.min(options?.chunkBytes ?? 64, 64) }));

    let text = "";
    const entries: PdfXRefEntry[] = [], abort = new AbortController();
    for (let number = 1; number <= 66; number++) {
      entries.push(plain(number,text.length));
      text += `${number} 0 obj << /Length ${number+1} 0 R >>\nstream\nx\nendstream\nendobj\n`;
    }
    const f = await fixture(text,entries,{maxRecursionDepth:Infinity,signal:abort.signal});
    const failure = new Error("cancel length staging"), write = f.fs.write!.bind(f.fs), close=f.fs.release.bind(f.fs);
    let release!: () => void, entered!: () => void, settled = false;
    const held = new Promise<void>(resolve => { release = resolve; });
    const cleaning = new Promise<void>(resolve => { entered = resolve; });
    const spy=vi.spyOn(f.fs,"write").mockImplementation(async(...args)=>{const count=await write(...args);abort.abort(failure);return count;});
    const cleanup=vi.spyOn(f.fs,"release").mockImplementation(async(...args)=>{entered();await held;return close(...args);});
    const pending = f.reader.get(1).finally(() => {settled=true;}).catch(error => error);
    try {
      await cleaning;
      await new Promise(resolve => setTimeout(resolve,0));
      expect(settled).toBe(false);
    } finally { release(); expect(await pending).toBe(failure); spy.mockRestore(); cleanup.mockRestore(); await f.close(); }
  });

  it("detects a discarded length ancestor reached through a compressed member", async () => {
    const a = "1 0 obj << /Length 2 0 R >>\nstream\na\nendstream\nendobj\n";
    const b = "2 0 obj << /Length 3 0 R >>\nstream\nb\nendstream\nendobj\n";
    const c = "3 0 obj << /Length 4 0 R >>\nstream\nc\nendstream\nendobj\n";
    const container = "10 0 obj << /Type /ObjStm /N 1 /First 4 /Length 2 0 R >>\nstream\n4 0 1\nendstream\nendobj";
    const f = await fixture(a + b + c + container, [plain(1), plain(2,a.length), plain(3,a.length+b.length),
      plain(10,a.length+b.length+c.length), compressed(4,0)]);
    try { await expect(f.reader.get(1)).rejects.toThrow("cycle"); } finally { await f.close(); }
  });

  it("honors cancellation and parser admission", async () => {
    const abort = new AbortController();
    const f = await fixture("1 0 obj (oversized) endobj", [plain(1)], { maxTokenBytes: 3, signal: abort.signal });
    await expect(f.reader.get(1)).rejects.toThrow();
    abort.abort(new Error("cancelled"));
    await expect(f.reader.get(1)).rejects.toThrow("cancelled");
    await f.close();
  });
  it("evicts decoded object streams and does not retain caller-mutated ASTs", async () => {
    const first = objectStream();
    const second = objectStream("3 0 <<>>", 1, 4).replace("10 0 obj", "20 0 obj");
    const f = await fixture(first + "\n" + second, [plain(10), plain(20, first.length + 1), compressed(1, 0),
      { objectNumber: 3, type: "compressed", objectStreamNumber: 20, indexInStream: 0 }], { objectStreamCacheEntries: 1 });
    const one = await f.reader.get(1);
    if (one?.value.kind === "dict") one.value.entries.push({ key: { kind: "name", decoded: "Mutated", rawBytes: encode("Mutated") }, value: { kind: "null" } });
    expect((await f.reader.get(1))?.value).toMatchObject({ entries: [] });
    const before = [...f.live];
    await f.reader.get(3);
    const after = [...f.live];
    expect(before).toHaveLength(3); // Xref, body and spilled two-member header.
    expect(after).toHaveLength(1); // Only the xref spills; the new body and header fit.
    expect(after.filter(entry => before.includes(entry))).toHaveLength(1); // Caller-owned xref only.
    expect((await f.reader.get(1))?.value).toMatchObject({ entries: [] });
    await f.close();
  });

  it("reuses the default working set across alternating compressed font resources", async () => {
    let text = "";
    const entries: PdfXRefEntry[] = [];
    for (let member = 1; member <= 8; member++) {
      const container = member * 10;
      entries.push(plain(container, text.length), { objectNumber: member, type: "compressed", objectStreamNumber: container, indexInStream: 0 });
      text += objectStream(`${member} 0 <<>>`, 1, 4).replace("10 0 obj", `${container} 0 obj`) + "\n";
    }
    const f = await fixture(text, entries);
    const create = vi.spyOn(f.fs, "createAnonymous"), reads = vi.spyOn(f.source, "read");
    let firstReads = 0;
    try {
      for (let pass = 0; pass < 3; pass++) {
        for (let member = 1; member <= 8; member++) expect((await f.reader.get(member))?.value).toMatchObject({ kind: "dict", entries: [] });
        if (pass === 0) firstReads = reads.mock.calls.length;
        else expect(reads).toHaveBeenCalledTimes(firstReads);
      }
      expect(create).not.toHaveBeenCalled(); // Bodies and headers fit their parser windows.
    } finally { create.mockRestore(); await f.close(); }
  });

  it.each([16, 32])("keeps %i small object-stream headers within the existing parser window budget", async count => {
    const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" };
    let text = "";
    const entries: PdfXRefEntry[] = [];
    for (let member = 1; member <= count; member++) {
      const container = count + member;
      const header = `${member} 0 `;
      entries.push(plain(container, text.length), { objectNumber: member, type: "compressed", objectStreamNumber: container, indexInStream: 0 });
      text += objectStream(header + "<< /Label (" + "x".repeat(80) + ") >>", 1, header.length).replace("10 0 obj", `${container} 0 obj`) + "\n";
    }
    await writeFuseFile(fs, "/input", encode(text));
    const source = await PdfFileSource.open(fs, "/input");
    const index = await PdfObjectIndex.build(entries, storage);
    const reader = new PdfObjectReader(source, index, storage, { chunkBytes: 64, cacheBytes: 64, objectStreamCacheEntries: 1 });
    const live = trackAnonymousFiles(fs), create = vi.spyOn(fs, "createAnonymous");
    try {
      for (let member = 1; member <= count; member++) expect((await reader.get(member))?.value).toMatchObject({ kind: "dict" });
      // The body still spills. A header that fits its existing parser window
      // must not acquire a second inode merely to write and read those bytes.
      expect(create).toHaveBeenCalledTimes(count);
      expect(live.size).toBe(1);
    } finally { await reader.close(); await index.close(); await source.close(); }
    expect(live.size).toBe(0);
    await fs.destroy();
  });

  it.each([16, 32])("keeps %i small decoded object streams within their parser window budget", async count => {
    const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" };
    let text = "";
    const entries: PdfXRefEntry[] = [];
    for (let member = 1; member <= count; member++) {
      const container = count + member, header = `${member} 0 `;
      entries.push(plain(container, text.length), { objectNumber: member, type: "compressed", objectStreamNumber: container, indexInStream: 0 });
      text += objectStream(header + "<<>>", 1, header.length).replace("10 0 obj", `${container} 0 obj`) + "\n";
    }
    await writeFuseFile(fs, "/input", encode(text));
    const source = await PdfFileSource.open(fs, "/input");
    const index = await PdfObjectIndex.build(entries, storage);
    const reader = new PdfObjectReader(source, index, storage, { chunkBytes: 64, cacheBytes: 64, objectStreamCacheEntries: 1 });
    const create = vi.spyOn(fs, "createAnonymous"), writes = vi.spyOn(fs, "write"), reads = vi.spyOn(fs, "read"), attributes = vi.spyOn(fs, "getattr");
    try {
      for (let pass = 0; pass < 2; pass++) for (let member = 1; member <= count; member++) {
        expect((await reader.get(member))?.value).toMatchObject({ kind: "dict", entries: [] });
      }
      expect(create).not.toHaveBeenCalled();
      expect(writes).not.toHaveBeenCalled();
      expect(reads.mock.calls.length).toBeLessThanOrEqual(4);
      expect(attributes.mock.calls.length).toBeLessThanOrEqual(4);
    } finally { await reader.close(); await index.close(); await source.close(); await fs.destroy(); }
  });

  it("cleans partial header writes while preserving the storage error", async () => {
    const f = await fixture(objectStream(), [plain(10), compressed(1, 0)]);
    const before = await readFuseDirectory(f.fs,"/scratch");
    const create=f.fs.createAnonymous!.bind(f.fs),write=f.fs.write!.bind(f.fs);
    const failure = new Error("write failed");let calls=0,failing:unknown;
    vi.spyOn(f.fs,"createAnonymous").mockImplementation(async(...args)=>{const file=await create(...args);if(++calls===2)failing=file.fh;return file;});
    vi.spyOn(f.fs,"write").mockImplementation(async(...args)=>{if(args[1]===failing)throw failure;return write(...args);});
    await expect(f.reader.get(1)).rejects.toBe(failure);
    expect(await readFuseDirectory(f.fs,"/scratch")).toEqual(before);
    await f.close();
  });

  it.each([65, 513])("reads %i compressed members with generated external storage and bounded writes", async count => {
    const first = count * 20;
    const dataSize = first + count * 5;
    const head = `${count + 1} 0 obj << /Type /ObjStm /N ${count} /First ${first} /Length ${dataSize} >>\nstream\n`;
    const tail = "\nendstream\nendobj";
    const size = head.length + dataSize + tail.length;
    const dataByte = (offset: number) => {
      if (offset >= first) return "null ".charCodeAt((offset - first) % 5);
      const ordinal = Math.floor(offset / 20);
      const row = `${String(ordinal + 1).padStart(9, "0")} ${String(ordinal * 5).padStart(9, "0")} `;
      return row.charCodeAt(offset % 20);
    };
    const tapeByte = (offset: number) => {
      const ordinal = Math.floor(offset / 16);
      const row = new Uint8Array(16); const view = new DataView(row.buffer);
      view.setFloat64(0, ordinal + 1); view.setFloat64(8, ordinal * 5);
      return row[offset % 16]!;
    };
    const live = new Set<{size:number;tape:boolean}>();
    let created=0,outstanding=0,peakWrite=0;
    const fs=anonymousFileSystem({
      create(){const state={size:0,tape:created++%2===1};live.add(state);return state;},size:state=>state.size,
      async write(state,offset,bytes){
        expect(offset).toBe(state.size);outstanding+=bytes.byteLength;peakWrite=Math.max(peakWrite,outstanding);
        expect(bytes.buffer.byteLength).toBeLessThanOrEqual(64);await Promise.resolve();
        for(let i=0;i<bytes.length;i++)expect(bytes[i]).toBe((state.tape?tapeByte:dataByte)(state.size+i));
        state.size+=bytes.length;outstanding-=bytes.byteLength;
      },
      async read(state,position,length){
        expect(length).toBeLessThanOrEqual(64);return Uint8Array.from({length:Math.min(length,state.size-position)},(_,i)=>(state.tape?tapeByte:dataByte)(position+i));
      },async release(state){live.delete(state);},
    });
    const input=rangeFileSystem(()=>size,async(position,length)=>{
      expect(length).toBeLessThanOrEqual(64);return Uint8Array.from({length:Math.min(length,size-position)},(_,i)=>{
        const at=position+i;return at<head.length?head.charCodeAt(at):at<head.length+dataSize?dataByte(at-head.length):tail.charCodeAt(at-head.length-dataSize);
      });
    },async()=>{});
    const source=await PdfFileSource.open(input,"/input",{chunkBytes:64,cacheBytes:128});
    const index = { async get(number: number): Promise<PdfXRefEntry | undefined> {
      return number === count + 1 ? plain(number) : number > 0 && number <= count ? { objectNumber: number, type: "compressed", objectStreamNumber: count + 1, indexInStream: number - 1 } : undefined;
    } };
    const reader = new PdfObjectReader(source, index, { fs, directory: "/authorized" }, { chunkBytes: 64, cacheBytes: 128 });
    for (const number of [count, 1, Math.ceil(count / 2)]) expect((await reader.get(number))?.value).toMatchObject({ kind: "null" });
    expect(created).toBe(2); expect(live.size).toBe(2); expect(peakWrite).toBeLessThanOrEqual(64);
    await reader.close(); expect(live.size).toBe(0); await source.close();
  });

  it("resolves compressed indirect lengths and indirect filter names", async () => {
    const payload = "1 0 2 5 <<>> 5";
    const hex = Array.from(encode(payload), byte => byte.toString(16).padStart(2, "0")).join("") + ">";
    const container = `10 0 obj << /Type /ObjStm /N 2 /First 8 /Length ${hex.length} /Filter 4 0 R >>\nstream\n${hex}\nendstream\nendobj\n`;
    const filter = "4 0 obj /ASCIIHexDecode endobj\n";
    const stream = "5 0 obj << /Length 2 0 R >>\nstream\nhello\nendstream\nendobj";
    const f = await fixture(container + filter + stream, [plain(10), compressed(1, 0), compressed(2, 1), plain(4, container.length), plain(5, container.length + filter.length)]);
    expect((await f.reader.get(1))?.value).toMatchObject({ kind: "dict" });
    const result = await f.reader.get(5);
    expect(result?.stream && result.stream.end - result.stream.start).toBe(5);
    await f.close();
  });

  it("cancels staged decoding and closes accepted concurrent reads before cleanup", async () => {
    const abort = new AbortController();
    const f = await fixture(objectStream(), [plain(10), compressed(1, 0), compressed(2, 1)], { signal: abort.signal });
    const before = await readFuseDirectory(f.fs,"/scratch");
    const write=f.fs.write!.bind(f.fs);
    const failure = new Error("cancel staged decode");
    vi.spyOn(f.fs,"write").mockImplementation(async(...args)=>{const count=await write(...args);abort.abort(failure);return count;});
    const results = Promise.allSettled([f.reader.get(1), f.reader.get(2)]);
    await f.reader.close();
    for (const result of await results) expect(result).toMatchObject({ status: "rejected", reason: failure });
    expect(await readFuseDirectory(f.fs,"/scratch")).toEqual(before);
    await f.close();
  });

  it.each([3, 6] as const)("authenticates and lazily decodes revision %i encrypted documents", async revision => {
    const doc = PdfDocument.create(); doc.addPage().drawText("retained encrypted document", { x: 20, y: 30 });
    const bytes = doc.save({ objectStreams: "generate", encrypt: { userPassword: "secret", revision } });
    const expected = PdfDocument.load(bytes, { password: "secret" }).cos;
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
    const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 31, cacheBytes: 62 });
    const opened = await openPdfObjectReader(source, { fs: fs, directory: "/scratch" }, { password: "secret", chunkBytes: 31, cacheBytes: 62 });
    expect(opened.encryption?.revision).toBe(revision);
    for (const object of expected.objects.values()) {
      if (object.value.kind !== "stream") continue;
      const actual: number[] = [];
      for await (const chunk of opened.reader.decodeStream(object.objectNumber, object.generationNumber)) { expect(chunk.length).toBeLessThanOrEqual(31); actual.push(...chunk); }
      expect(new Uint8Array(actual)).toEqual(decodeStreamObject(object.value, Infinity, node => expected.resolve(node)));
    }
    const info = await opened.reader.get(opened.crossReference.infoRef!.objectNumber);
    expect(info?.value).toMatchObject({ kind: "dict" });
    if (info?.value.kind === "dict") expect(dictGet(info.value, "Producer")).toMatchObject({ bytes: new TextEncoder().encode("@poe-code/pdf-ast") });
    await opened.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect((await source.read(0, 1))[0]).toBe(37); await source.close();
  });

  it.each([
    ["pdfjs-issue6010_1.pdf", "abc"], ["pdfjs-issue6010_2.pdf", "æøå"],
    ["pdfjs-saslprep-r6.pdf", "SªSL\u00adprep"], ["pypdf-r5-saslprep.pdf", "SaSLprep"],
  ])("matches buffered decryption of independent fixture %s", async (file, password) => {
    const bytes = new Uint8Array(readFileSync(new URL(`../fixtures/${file}`, import.meta.url)));
    const expected = PdfDocument.load(bytes, { password }).cos;
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
    const source = await PdfFileSource.open(fs, "/input");
    const opened = await openPdfObjectReader(source, { fs: fs, directory: "/scratch" }, { password });
    for await (const entry of opened.crossReference.index.entries()) {
      if (entry.type === "free") continue;
      const object = expected.objects.get(entry.objectNumber);
      if (object?.value.kind !== "stream") continue;
      const actual: number[] = [];
      for await (const chunk of opened.reader.decodeStream(entry.objectNumber, entry.generationNumber ?? 0)) for (const byte of chunk) actual.push(byte);
      expect(new Uint8Array(actual)).toEqual(decodeStreamObject(object.value, Infinity, node => expected.resolve(node)));
    }
    await opened.close(); await source.close(); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });

  it("removes the owned index on authentication failure", async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", doc.save({ encrypt: { userPassword: "secret", revision: 3 } }));
    const source = await PdfFileSource.open(fs, "/input");
    await expect(openPdfObjectReader(source, { fs: fs, directory: "/scratch" }, { password: "wrong" })).rejects.toThrow();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await source.close();
  });

  it("finishes accepted reads before closing its owned index", async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
    const source = await PdfFileSource.open(fs, "/input");
    const opened = await openPdfObjectReader(source, { fs: fs, directory: "/scratch" });
    const pending = opened.reader.get(opened.crossReference.rootRef.objectNumber);
    const closing = opened.close();
    expect((await pending)?.value).toMatchObject({ kind: "dict" });
    await closing; expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await source.close();
  });

  it("cleans discovered indexes when reader configuration is invalid", async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
    const source = await PdfFileSource.open(fs, "/input");
    await expect(openPdfObjectReader(source, { fs: fs, directory: "/scratch" }, { objectStreamCacheEntries: 0 })).rejects.toThrow();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); await source.close();
  });

});

it("repairs an intact xref whose trailer root resolves to an Info dictionary", async () => {
  const bytes = new Uint8Array(readFileSync(new URL("../fixtures/pdfjs-issue9418.pdf", import.meta.url)));
  const expected = PdfDocument.load(bytes).cos.rootRef;
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const source = await PdfFileSource.open(fs, "/input");
  const opened = await openPdfObjectReader(source, { fs: fs, directory: "/scratch" }, { recovery: "repair" });
  try {
    expect(opened.crossReference.rootRef.objectNumber).toBe(expected.objectNumber);
    const root = await opened.reader.get(expected.objectNumber, expected.generationNumber);
    expect(root?.value.kind === "dict" && dictGet(root.value, "Pages")?.kind).toBe("ref");
  } finally { await opened.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});


it("keeps indirect filter ancestor tracking bounded while decoding", async () => {
  const count = 256;
  let text = "1 0 obj << /Filter 2 0 R /Length 11 >>\nstream\n68656c6c6f>\nendstream\nendobj\n";
  const entries = [plain(1)];
  for (let number = 2; number <= count + 2; number++) {
    entries.push(plain(number, text.length));
    text += `${number} 0 obj ${number === count + 2 ? "/ASCIIHexDecode" : `${number + 1} 0 R`} endobj\n`;
  }
  const f = await fixture(text, entries, { maxRecursionDepth: Infinity });
  const add = Set.prototype.add;
  let maximum = 0;
  Set.prototype.add = function<T>(this: Set<T>, value: T): Set<T> {
    const result = add.call(this, value); maximum = Math.max(maximum, this.size); return result;
  };
  try {
    let output = "";
    for await (const chunk of f.reader.decodeStream(1)) output += new TextDecoder().decode(chunk);
    expect(output).toBe("hello");
    expect(maximum).toBeLessThanOrEqual(64);
  } finally { Set.prototype.add = add; await f.close(); }
});


it.each(["cycle", "depth", "nodes", "staging", "write", "cancel"])("cleans filter ancestry after %s failure", async mode => {
  // Force actual index spills while keeping the generated fixture small.
  const build = PdfObjectIndex.build;
  vi.spyOn(PdfObjectIndex, "build").mockImplementation((input, storage, options) =>
    build(input, storage, { ...options, chunkBytes: Math.min(options?.chunkBytes ?? 64, 64) }));

  let text = "1 0 obj << /Filter 2 0 R /Length 3 >>\nstream\n61>\nendstream\nendobj\n";
  const entries = [plain(1)], abort = new AbortController();
  for (let number = 2; number <= 132; number++) {
    entries.push(plain(number, text.length));
    text += `${number} 0 obj ${number === 132 ? 2 : number + 1} 0 R endobj\n`;
  }
  const f = await fixture(text, entries, { maxRecursionDepth: mode === "depth" ? 100 : Infinity,
    maxNodes: mode === "nodes" ? 100 : Infinity, maxTraversalStagingBytes: mode === "staging" ? 0 : Infinity,
    signal: abort.signal, recovery: "repair" });
  const before = await readFuseDirectory(f.fs,"/scratch"), failure = new PdfError("E_PARSE", "caller filter backing failed");
  const write = f.fs.write!.bind(f.fs);
  const spy = vi.spyOn(f.fs, "write").mockImplementation(async (...args) => {
    if (mode === "write") throw failure;
    const count=await write(...args);if(mode==="cancel")abort.abort(failure);return count;
  });
  try {
    if (mode === "write" || mode === "cancel") await expect(f.reader.decodeStream(1).next()).rejects.toBe(failure);
    else await expect(f.reader.decodeStream(1).next()).rejects.toThrow(mode === "cycle" ? "cycle" : "limit");
    expect(await readFuseDirectory(f.fs,"/scratch")).toEqual(before);
    if (mode !== "cancel") await expect(f.reader.get(999)).resolves.toBeUndefined();
  } finally { spy.mockRestore(); await f.close(); }
});

it("detects filter ancestors reached through compressed object stream lengths", async () => {
  const first = "1 0 obj << /Filter 2 0 R /Length 3 >>\nstream\n61>\nendstream\nendobj\n";
  const second = "2 0 obj 3 0 R endobj\n";
  const third = "3 0 obj 4 0 R endobj\n";
  const container = "10 0 obj << /Type /ObjStm /N 1 /First 4 /Length 2 0 R >>\nstream\n4 0 /ASCIIHexDecode\nendstream\nendobj";
  const f = await fixture(first + second + third + container, [plain(1), plain(2, first.length),
    plain(3, first.length + second.length), plain(10, first.length + second.length + third.length), compressed(4, 0)]);
  try { await expect(f.reader.decodeStream(1).next()).rejects.toThrow("cycle"); }
  finally { await f.close(); }
});

it("reuses filter references across sibling entries but rejects nested ancestor cycles", async () => {
  const first = "1 0 obj << /Filter [2 0 R 2 0 R] /Length 5 >>\nstream\n3631>\nendstream\nendobj\n";
  const second = "2 0 obj 3 0 R endobj\n";
  for (const cycle of [false, true]) {
    const third = `3 0 obj ${cycle ? "[2 0 R]" : "/ASCIIHexDecode"} endobj`;
    const f = await fixture(first + second + third, [plain(1), plain(2, first.length), plain(3, first.length + second.length)]);
    try {
      if (cycle) await expect(f.reader.decodeStream(1).next()).rejects.toThrow("cycle");
      else {
        let output = ""; for await (const bytes of f.reader.decodeStream(1)) output += new TextDecoder().decode(bytes);
        expect(output).toBe("a");
      }
    } finally { await f.close(); }
  }
});

it("does not repair a caller-backing failure while reading a stored root stream Length",async()=>{
  const failure=new PdfError("E_PARSE","root Length backing failed");
  let end=0;
  const storage={allocate(length:number){const position=end;end+=length;return position;},async write(){},async read():Promise<Uint8Array>{throw failure;}};
  const f=await fixture("1 0 obj << /Length 1 >>\nstream\nx\nendstream\nendobj",[plain(1)],{recovery:"repair"});
  try{await expect(f.reader.get(1,0,{dictionaryStorage:storage,storeRootDictionary:true})).rejects.toBe(failure);}finally{await f.close();}
});
