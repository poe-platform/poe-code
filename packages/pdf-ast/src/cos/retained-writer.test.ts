import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import {anonymousFileSystem} from '../../testing/fuse.js';
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosDict, cosName, cosNumber, cosRef, cosStream, cosString } from "../ast.js";
import { serializeCosDocument } from "./writer.js";
import { serializeRetainedCosDocumentChunks } from "./retained-writer.js";

it("preserves ordinary serializer bytes with sparse generations and borrowed stream chunks", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const payload = new TextEncoder().encode("stream payload"), dict = cosDict({ Length: cosNumber(999), Custom: cosString("value") });
  dict.entries.push({ key: cosName("Length"), value: cosNumber(1) });
  const objects = [{ objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog") }) },
    { objectNumber: 4, generationNumber: 2, value: cosStream(payload, { dict, compress: false }) }];
  async function* input() {
    yield objects[0]!;
    yield { objectNumber: 4, generationNumber: 2, value: dict, stream: { length: payload.length, chunks: (async function* () {
      const scratch = new Uint8Array(3);
      for (let at = 0; at < payload.length; at += 3) { const count = Math.min(3, payload.length - at); scratch.set(payload.subarray(at, at + count)); yield scratch.subarray(0, count); }
    })() } };
  }
  const chunks = [];
  for await (const bytes of serializeRetainedCosDocumentChunks({ objects: input(), rootRef: cosRef(1), chunkBytes: 7 }, { fs: fs, directory: "/scratch" })) {
    expect(bytes.buffer.byteLength).toBeLessThanOrEqual(7); chunks.push(bytes.slice()); bytes.fill(0); await Promise.resolve();
  }
  expect(new Uint8Array(Buffer.concat(chunks))).toEqual(serializeCosDocument({ objects, rootRef: cosRef(1) }));
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("does not pull objects or payloads ahead of the consumer and closes on return", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); let pulled = 0, closed = false;
  async function* objects() { try { pulled++; yield { objectNumber: 1, generationNumber: 0, value: cosNumber(3) }; pulled++; } finally { closed = true; } }
  const output = serializeRetainedCosDocumentChunks({ objects: objects(), rootRef: cosRef(1), chunkBytes: 4 }, { fs: fs, directory: "/scratch" });
  await output.next(); await Promise.resolve(); expect(pulled).toBe(0);
  for (let i = 0; i < 20 && !pulled; i++) await output.next();
  expect(pulled).toBe(1); await output.return(); expect(closed).toBe(true); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["short", "long", "order", "budget", "cancel"])("rejects %s output and releases backing", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const controller = new AbortController(), reason = new Error("cancel writer");
  async function* objects() {
    yield { objectNumber: 1, generationNumber: 0, value: cosDict({}), stream: { length: 4, chunks: (async function* () {
      if (mode === "cancel") controller.abort(reason);
      yield new Uint8Array(mode === "short" ? 3 : mode === "long" ? 5 : 4);
    })() } };
    if (mode === "order") yield { objectNumber: 1, generationNumber: 0, value: cosNumber(0) };
  }
  await expect((async () => { for await (const ignored of serializeRetainedCosDocumentChunks({ objects: objects(), rootRef: cosRef(1), signal: controller.signal,
    ...(mode === "budget" ? { maxOutputBytes: 1 } : {}) }, { fs: fs, directory: "/scratch" })) void ignored; })()).rejects.toThrow();
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([4097, 8193])("writes %i objects with scalar external xref backing and fixed ranges", async count => {
  const header = new TextEncoder().encode("%PDF-1.7\n%\x81\x81\x81\x81\n\n").length;
  const fixed = " 0 obj\nnull\nendobj\n\n".length;
  function position(number: number) {
    let result = header + (number - 1) * fixed;
    for (let digits = 1, first = 1; first < number; digits++, first *= 10) result += Math.min(number - first, first * 9) * digits;
    return result;
  }
  function expected(at: number, length: number) {
    const bytes = new Uint8Array(length);
    for (let offset = 0; offset < length; offset++) {
      const absolute = at + offset - 8, number = Math.floor(absolute / 16), local = absolute % 16;
      if (number < 1 || number > count || local >= 8) continue;
      const record = new Uint8Array(8); new DataView(record.buffer).setFloat64(0, position(number)); bytes[offset] = record[local]!;
    }
    return bytes;
  }
  let opens = 0, closes = 0, size = 0, peak = 0, active = false;
  const fs=anonymousFileSystem({
    create(){opens++;return null;},size:()=>size,
    async write(_state,at,bytes){expect(active).toBe(false);active=true;peak=Math.max(peak,bytes.length);expect(bytes).toEqual(expected(at,bytes.length));await Promise.resolve();size=Math.max(size,at+bytes.length);active=false;},
    async read(_state,at,length){expect(active).toBe(false);peak=Math.max(peak,length);return expected(at,length);},async release(){closes++;},
  });
  async function* objects() { for (let number = 1; number <= count; number++) yield { objectNumber: number, generationNumber: 0, ...(number % 2 ? { value: { kind: "null" as const } } : { body: { length: 4, chunks: [new TextEncoder().encode("null")] } }) }; }
  let total = 0;
  for await (const bytes of serializeRetainedCosDocumentChunks({ objects: objects(), rootRef: cosRef(1), chunkBytes: 64 }, { fs, directory: "/external" })) {
    expect(bytes.buffer.byteLength).toBeLessThanOrEqual(64); total += bytes.length; await Promise.resolve();
  }
  expect(total).toBeGreaterThan(count * 20); expect(opens).toBe(1); expect(closes).toBe(1); expect(peak).toBeLessThanOrEqual(16384);
});

it.each(["short", "long", "limit", "cancel", "failure"])("owns serialized body cleanup after %s", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const controller = new AbortController(), reason = new Error("body failed"); let closed = false, pulled = false;
  async function* chunks() {
    try {
      pulled = true;
      if (mode === "failure") throw reason;
      if (mode === "cancel") controller.abort(reason);
      yield new Uint8Array(mode === "short" ? 3 : mode === "long" ? 5 : 4);
    } finally { closed = true; }
  }
  const objects = [{ objectNumber: 1, generationNumber: 0, body: { length: 4, chunks: chunks() } }];
  await expect((async () => { for await (const ignored of serializeRetainedCosDocumentChunks({ objects, rootRef: cosRef(1), signal: controller.signal,
    ...(mode === "limit" ? { maxOutputBytes: 31 } : {}) }, { fs: fs, directory: "/scratch" })) void ignored; })()).rejects.toThrow();
  expect(pulled).toBe(mode !== "limit"); expect(closed).toBe(mode !== "limit"); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("yields to timer cancellation while splitting one large serialized body chunk", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const controller = new AbortController(), reason = new Error("cancel body"); let closed = false;
  async function* chunks() { try { yield new Uint8Array(1024 * 1024); } finally { closed = true; } }
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect((async () => { for await (const ignored of serializeRetainedCosDocumentChunks({ objects: [{ objectNumber: 1, generationNumber: 0, body: { length: 1024 * 1024, chunks: chunks() } }],
      rootRef: cosRef(1), chunkBytes: 1024, signal: controller.signal }, { fs: fs, directory: "/scratch" })) void ignored; })()).rejects.toBe(reason);
  } finally { clearTimeout(timer); }
  expect(closed).toBe(true); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("indexes provided physical order and rejects duplicate identities", async () => {
  const { parseCosDocument } = await import("./parser.js");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const storage = { fs: fs, directory: "/scratch" };
  const objects = [3, 1, 2].map(objectNumber => ({ objectNumber, generationNumber: 0, value: cosDict({ Number: cosNumber(objectNumber) }) }));
  const locations: { number: number; start: number; end: number }[] = [], chunks = []; let length = 0;
  for await (const bytes of serializeRetainedCosDocumentChunks({ objects, objectOrder: "provided", rootRef: cosRef(1), onObjectWritten(number, start, end) { locations.push({ number, start, end }); }, onComplete(size) { length = size; } }, storage)) chunks.push(bytes);
  const bytes = new Uint8Array(Buffer.concat(chunks)), parsed = parseCosDocument(bytes);
  expect(length).toBe(bytes.length); expect(locations.map(item => item.number)).toEqual([3, 1, 2]);
  for (const location of locations) { expect(parsed.revisions[0]!.entries.get(location.number)?.offset).toBe(location.start); expect(location.end).toBeGreaterThan(location.start); }
  await expect((async () => { for await (const ignored of serializeRetainedCosDocumentChunks({ objects: [objects[0]!, objects[0]!], rootRef: cosRef(3), objectOrder: "provided" }, storage)) void ignored; })()).rejects.toThrow("Duplicate");
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});


it.each(["duplicate", "index", "objects", "identity"])("cleans compressed xref backing after %s rejection", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  async function* entries() { yield { objectNumber: mode === "duplicate" ? 1 : 2, objectStreamNumber: mode === "identity" ? 0 : 1, index: 0 }; }
  const output = serializeRetainedCosDocumentChunks({ objects: [{ objectNumber: 1, generationNumber: 0, value: cosDict({}) }], rootRef: cosRef(1),
    compressedObjects: { xrefObjectNumber: 3, entries: entries() }, ...(mode === "index" ? { maxIndexBytes: 48 } : mode === "objects" ? { maxObjects: 2 } : {}) }, { fs: fs, directory: "/scratch" });
  await expect((async () => { for await (const ignored of output) void ignored; })()).rejects.toThrow(mode === "duplicate" ? "Duplicate" : mode === "identity" ? "Invalid" : "limit");
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

// Keep spill/failure coverage small even when the production default grows.
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const storage = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...storage, PagedStorage: class extends storage.PagedStorage {
    constructor(...args: ConstructorParameters<typeof storage.PagedStorage>) { super(args[0], args[1] ?? 1, args[2]); }
  } };
});

it("does not timer-delay small cached object and xref writes", async () => {
  const fs = createMemoryFuseFileSystem(), clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const timer = vi.spyOn(globalThis, "setTimeout");
  async function* objects() { for (let i = 1; i <= 64; i++) yield { objectNumber: i, generationNumber: 0, value: cosNumber(i) }; }
  try {
    for await (const chunk of serializeRetainedCosDocumentChunks({ objects: objects(), rootRef: cosRef(1) }, { fs, directory: "/" })) expect(chunk.length).toBeGreaterThan(0);
    expect(timer).not.toHaveBeenCalled();
  } finally { timer.mockRestore(); clock.mockRestore(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
