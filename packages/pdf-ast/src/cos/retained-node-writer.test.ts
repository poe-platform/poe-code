import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosDict, cosName, cosNumber, cosRef, cosString, type PdfCosNode } from "../ast.js";
import { appendStoredRecord } from "../content/stored-record.js";
import { serializeCosNodeBytes } from "./writer.js";
import { serializeRetainedCosNodeChunks } from "./retained-node-writer.js";
import { PdfMutableObjectStore } from "./mutable-object-store.js";

it.each(["numbers", "structure dictionaries"])("avoids per-token staging buffers for %s", async kind => {
  const node = cosArray(Array.from({ length: 256 }, (_, index) => kind === "numbers" ? cosNumber(index) : cosDict({
    S: cosName("P"), P: cosRef(index + 1), K: cosNumber(index),
    Alt: cosString("a(b)\\c\n"), ActualText: { kind: "string", format: "hex", bytes: Uint8Array.of(0, 128, 255) },
    Missing: { kind: "null" }, Marked: { kind: "boolean", value: true },
  })));
  const expected = serializeCosNodeBytes(node), chunks: Uint8Array[] = [];
  let allocatedBytes = 0;
  vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, { construct(target, args) {
    if (typeof args[0] === "number") allocatedBytes += args[0];
    return Reflect.construct(target, args);
  } }));
  try {
    for await (const chunk of serializeRetainedCosNodeChunks(node)) chunks.push(chunk);
  } finally { vi.unstubAllGlobals(); }
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(expected));
  expect(chunks.every(chunk => chunk.buffer.byteLength <= 16384)).toBe(true);
  // Count cumulative explicit backing allocations, not live memory or UTF-8 encoding.
  expect(allocatedBytes).toBeLessThanOrEqual(Math.ceil(expected.length / 16384) * 16384 + expected.length * 2);
});

it.each([1, 7, 4096])("preserves scalar bytes and output limits with %i-byte chunks", async chunkBytes => {
  const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
  const node = cosArray([
    cosName("name /#é😀"), cosNumber(1e-7), cosRef(19, 2), { kind: "boolean", value: false },
    { kind: "string", bytes }, { kind: "string", format: "hex", bytes },
    { ...cosNumber(1), raw: "1😀" },
  ]);
  const expected = serializeCosNodeBytes(node);
  const chunks: Uint8Array[] = [];
  for await (const chunk of serializeRetainedCosNodeChunks(node, { chunkBytes, maxOutputBytes: expected.length })) {
    expect(chunk.buffer.byteLength).toBeLessThanOrEqual(chunkBytes);
    expect(chunk.buffer).not.toBe(bytes.buffer);
    chunks.push(chunk);
  }
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(expected));
  await expect((async () => {
    for await (const chunk of serializeRetainedCosNodeChunks(node, { chunkBytes, maxOutputBytes: expected.length - 1 })) void chunk;
  })()).rejects.toMatchObject({ code: "E_LIMIT" });
});

it("observes cancellation inside an ordinary string without visiting later values", async () => {
  const controller = new AbortController(), reason = new Error("cancel string");
  let visited = false;
  const later = { ...cosNumber(2), get value() { visited = true; return 2; } };
  const iterator = serializeRetainedCosNodeChunks(cosArray([cosString("x".repeat(8192)), later]), { chunkBytes: 128, signal: controller.signal });
  expect((await iterator.next()).done).toBe(false);
  expect(visited).toBe(false);
  controller.abort(reason);
  await expect(iterator.next()).rejects.toBe(reason);
  expect(visited).toBe(false);
});

it.each(["literal", "hex"] as const)("serializes backed containers and %s strings with byte parity", async format => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const backing = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 4), store = new PdfMutableObjectStore({ fs: fs, directory: "/scratch" });
  const bytes = Uint8Array.from({ length: 32768 }, (_, i) => i % 256), position = backing.allocate(bytes.length); await backing.write(position, bytes);
  const string: PdfCosNode = { kind: "string", format, bytes: new Uint8Array(), storedBytes: { storage: backing, position, byteLength: bytes.length } };
  const arrayPosition = await appendStoredRecord(backing, string, -1);
  const array: PdfCosNode = { kind: "array", items: [], storedItems: { storage: backing, position: arrayPosition, length: 1 } };
  const dictPosition = await appendStoredRecord(backing, { key: cosName("Value"), value: array }, -1);
  const dict: PdfCosNode = { kind: "dict", entries: [], storedEntries: { storage: backing, position: dictPosition, length: 1 } };
  const expected = serializeCosNodeBytes(cosDict({ Value: cosArray([{ kind: "string", format, bytes }]) }));
  try {
    const parts = []; for await (const part of serializeRetainedCosNodeChunks(dict, { chunkBytes: 127 })) { expect(part.buffer.byteLength).toBeLessThanOrEqual(127); parts.push(part); await Promise.resolve(); }
    expect(Buffer.concat(parts)).toEqual(Buffer.from(expected));
    const ref = await store.allocate(dict); expect(serializeCosNodeBytes((await store.get(ref.objectNumber))!.value)).toEqual(expected);
    await store.set({ objectNumber: ref.objectNumber, generationNumber: 0, value: dict, stream: { length: 2, chunks: [Uint8Array.of(1, 2)] } });
    const output = []; for await (const object of store.outputObjects()) { for await (const chunk of object.body.chunks) output.push(chunk); }
    expect(Buffer.concat(output)).toEqual(Buffer.from(serializeCosNodeBytes({ kind: "stream", dict: cosDict({ Value: cosArray([{ kind: "string", format, bytes }]), Length: cosNumber(2) }), rawBytes: Uint8Array.of(1, 2) })));
  } finally { await store.close(); await backing.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("rejects limits before reading backing and preserves cancellation", async () => {
  let reads = 0;
  const storage = { allocate: () => 0, write: async () => {}, read: async (_position: number, length: number) => { reads++; return new Uint8Array(length); } };
  const node: PdfCosNode = { kind: "string", bytes: new Uint8Array(), storedBytes: { storage, position: 0, byteLength: 4096 } };
  const consume = async (options: Parameters<typeof serializeRetainedCosNodeChunks>[1]) => { for await (const bytes of serializeRetainedCosNodeChunks(node, options)) void bytes; };
  await expect(consume({ maxOutputBytes: 1 })).rejects.toMatchObject({ code: "E_LIMIT" }); expect(reads).toBe(0);
  const controller = new AbortController(), reason = new Error("stop"); controller.abort(reason);
  await expect(consume({ signal: controller.signal })).rejects.toBe(reason); expect(reads).toBe(0);
  await expect((async () => { for await (const part of serializeRetainedCosNodeChunks(cosArray([cosArray([cosString("x")])]), { maxRecursionDepth: 1 })) void part; })()).rejects.toMatchObject({ code: "E_LIMIT" });
});

it("keeps the old mutable value when a borrowed backing read fails", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const store = new PdfMutableObjectStore({ fs: fs, directory: "/scratch" });
  const reason = new Error("backing read failed");
  const storage = { allocate: () => 0, write: async () => {}, read: async () => { throw reason; } };
  try {
    const ref = await store.allocate(cosNumber(7));
    await expect(store.set({ objectNumber: ref.objectNumber, generationNumber: 0, value: { kind: "string", bytes: new Uint8Array(), storedBytes: { storage, position: 0, byteLength: 4096 } } })).rejects.toBe(reason);
    expect((await store.get(ref.objectNumber))!.value).toMatchObject({ kind: "number", value: 7 });
  } finally { await store.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([262144, 524288])("streams %i generated borrowed bytes with bounded reads and owned output", async length => {
  const scratch = new Uint8Array(4096).fill(42); let reads = 0;
  const storage = { allocate: () => 0, write: async () => {}, read: async (_position: number, size: number) => { expect(size).toBeLessThanOrEqual(4096); reads++; return scratch.subarray(0, size); } };
  const node: PdfCosNode = { kind: "string", bytes: new Uint8Array(), storedBytes: { storage, position: 0, byteLength: length } };
  let total = 0; const held: Uint8Array[] = [];
  for await (const bytes of serializeRetainedCosNodeChunks(node, { chunkBytes: 1024 })) {
    expect(bytes.buffer.byteLength).toBeLessThanOrEqual(1024);
    if (!total) { expect(bytes[0]).toBe(40); expect(reads).toBe(1); held.push(bytes); }
    total += bytes.length; await Promise.resolve();
  }
  expect(total).toBe(length + 2); expect(held[0]![0]).toBe(40); expect(held[0]![1]).toBe(42); expect(reads).toBe(length / 4096);
});

it("observes cancellation between emitted chunks of an ordinary stream", async () => {
  const controller = new AbortController(), reason = new Error("cancel output");
  const node: PdfCosNode = { kind: "stream", dict: cosDict({}), rawBytes: new Uint8Array(65536) };
  const iterator = serializeRetainedCosNodeChunks(node, { chunkBytes: 128, signal: controller.signal });
  expect((await iterator.next()).done).toBe(false); controller.abort(reason);
  await expect(iterator.next()).rejects.toBe(reason);
});

it("optionally preserves parsed string encodings through backed traversal", async () => {
  const bytes = Uint8Array.of(0, 65, 255), storage = { allocate: () => 0, write: async () => {}, read: async (position: number, length: number) => bytes.subarray(position, position + length) };
  const value: PdfCosNode = { kind: "string", encoding: "hex", bytes: new Uint8Array(), storedBytes: { storage, position: 0, byteLength: 3 } };
  for (const preserveStringEncoding of [false, true]) {
    const parts = []; for await (const part of serializeRetainedCosNodeChunks(value, { preserveStringEncoding })) parts.push(part);
    expect(Buffer.concat(parts)).toEqual(Buffer.from(serializeCosNodeBytes({ kind: "string", bytes, format: preserveStringEncoding ? "hex" : "literal" })));
  }
});
