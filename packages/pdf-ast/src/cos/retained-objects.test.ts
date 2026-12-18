import { trackAnonymousFiles } from "../../testing/fuse.js";
import { randomFillSync } from "node:crypto";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createByteCodec } from "@poe-code/compression";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { parseCosDocument } from "./parser.js";
import { serializeCosDocument } from "./writer.js";
import { serializeRetainedCosDocumentChunks } from "./retained-writer.js";
import { saveRetainedDocumentChunks } from "../edit/retained-save.js";
import { copyRetainedPagesChunks } from "../edit/retained-page-copy.js";
import { retainedCosObjects } from "./retained-objects.js";
import { prepareEncryptedCosDocumentSteps } from "./security.js";
import { encodeAsciiHex } from "./filters.js";
import { cosArray, cosDict, cosName, cosNull, cosNumber, cosStream, cosString, dictGet, dictSet } from "../ast.js";

it.each(["buffered", "buffered-stream", "buffered-qdf", "retained", "copy"])("honors explicit decode levels while preserving omitted defaults: %s", async route => {
  const plain = new Uint8Array([113, 13, 10, 81]), normalized = new Uint8Array([113, 10, 81]);
  const runLength = new Uint8Array([3, 113, 13, 10, 81, 128]);
  const chain = cosStream(runLength, { compress: true }).rawBytes, flate = cosStream(plain, { compress: true }).rawBytes;
  const original = PdfDocument.create();
  for (const [bytes, filter] of [
    [runLength, cosName("RunLengthDecode")], [runLength, cosName("RL")],
    [chain, cosArray([cosName("FlateDecode"), cosName("RunLengthDecode")])], [flate, cosName("FlateDecode")]
  ] as const) dictSet(original.addPage().pageDict, "Contents", original.cos.allocateObject(cosStream(bytes, { dict: cosDict({ Filter: filter }) })));
  const input = original.save(), fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input);
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const document = await PdfRetainedDocument.open(source, storage);
  try {
    // Native QPDF 12.4.2 controls; omitted options retain the library's existing behavior.
    for (const [decodeLevel, normalizeContent, expected] of [
      [undefined, false, [plain, plain, plain, plain]],
      [undefined, true, [normalized, normalized, normalized, normalized]],
      ["none", false, [runLength, runLength, chain, flate]],
      ["none", true, [runLength, runLength, chain, normalized]],
      ["generalized", false, [runLength, runLength, chain, plain]],
      ["generalized", true, [runLength, runLength, chain, normalized]],
      ["specialized", false, [plain, plain, plain, plain]],
      ["specialized", true, [normalized, normalized, normalized, normalized]],
      ["all", false, [plain, plain, plain, plain]],
      ["all", true, [normalized, normalized, normalized, normalized]]
    ] as const) {
      if (route.startsWith("buffered") && !normalizeContent) continue;
      const options = { normalizeContent, ...(decodeLevel ? { decodeLevel } : {}) };
      let output: Uint8Array;
      if (route.startsWith("buffered")) {
        const buffered = PdfDocument.load(input);
        for (const object of buffered.cos.objects.values()) if (object.value.kind === "stream") buffered.cos.decodeStream(object.value);
        if (route === "buffered-stream") {
          const bytes = []; for await (const chunk of buffered.saveStream(options)) bytes.push(chunk);
          output = new Uint8Array(Buffer.concat(bytes));
        } else output = buffered.save({ ...options, qdf: route === "buffered-qdf" });
      } else {
        const chunks = route === "copy"
          ? copyRetainedPagesChunks(document, [0, 1, 2, 3], storage, { ...options, uncompressStreams: true })
          : saveRetainedDocumentChunks(document, storage, { ...options, streamMode: "uncompress" });
        const bytes = []; for await (const chunk of chunks) bytes.push(chunk);
        output = new Uint8Array(Buffer.concat(bytes));
      }
      const reopened = PdfDocument.load(output);
      const actual = reopened.getPages().map(page => {
        const content = reopened.cos.resolve(dictGet(page.pageDict, "Contents"));
        const stream = content?.kind === "array" ? reopened.cos.resolve(content.items[0]) : content;
        if (stream?.kind !== "stream") throw new Error("Missing stream");
        return stream.rawBytes;
      });
      expect(actual, `${decodeLevel}/${normalizeContent}`).toEqual(expected);
      expect(await readFuseFile(fs, "/input")).toEqual(input);
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["ordinary", "encrypted", "explicit-crypt", "object-stream"])("rewrites all %s COS objects with exact serializer bytes", async mode => {
  const original = PdfDocument.create(); original.addPage([100, 200]).drawText("Retained rewrite", { x: 10, y: 20 });
  original.cos.allocateObject(cosStream(new TextEncoder().encode("unreachable payload".repeat(20000)), { dict: cosDict({ Type: cosName("Unused"), Value: cosNumber(17) }), compress: true }));
  original.cos.objects.set(900, { objectNumber: 900, generationNumber: 4, value: cosString("sparse generation") });
  let input = original.save(mode === "encrypted" ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : mode === "object-stream" ? { objectStreams: "generate" } : {});
  if (mode === "explicit-crypt") {
    const root = original.cos.resolveDict(original.cos.rootRef)!;
    for (const ref of [original.cos.rootRef, dictGet(root, "Pages")!, original.getPage(0).ref]) {
      if (ref.kind !== "ref") throw new Error("Missing structural reference");
      const object = original.cos.objects.get(ref.objectNumber)!;
      original.cos.objects.set(ref.objectNumber, { ...object, value: cosStream(new TextEncoder().encode("structural payload"), { dict: object.value as ReturnType<typeof cosDict>, compress: true }) });
    }
    const work = prepareEncryptedCosDocumentSteps(original.cos, { userPassword: "reader", ownerPassword: "owner" }); let step = work.next(); while (!step.done) step = work.next();
    const prepared = step.value;
    const objects = prepared.objects.map(object => {
      if (object.value.kind !== "stream") return object;
      const stream = object.value, filter = dictGet(stream.dict, "Filter");
      dictSet(stream.dict, "Filter", cosArray([cosName("ASCIIHexDecode"), cosName("Crypt"), ...(filter?.kind === "array" ? filter.items : filter ? [filter] : [])]));
      dictSet(stream.dict, "DecodeParms", cosArray([cosNull(), cosDict({ Name: cosName("StdCF") }), ...(filter ? [cosNull()] : [])]));
      return { ...object, value: cosStream(encodeAsciiHex(stream.rawBytes), { dict: stream.dict, compress: false }) };
    });
    input = serializeCosDocument({ ...prepared, objects });
  }
  const parsed = parseCosDocument(input, { password: "reader" });
  const expected = serializeCosDocument({ objects: [...parsed.objects.values()], rootRef: parsed.rootRef, infoRef: parsed.infoRef, idArray: parsed.idArray, version: parsed.version });
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input); const storage = { fs: fs, directory: "/scratch" };
  const source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage, { password: "reader" });
  try {
    const ref = document.crossReference, chunks = [];
    for await (const bytes of serializeRetainedCosDocumentChunks({ objects: retainedCosObjects(document, storage), rootRef: ref.rootRef, infoRef: ref.infoRef, idArray: ref.idArray, version: ref.version, chunkBytes: 4096 }, storage)) { expect(bytes.length).toBeLessThanOrEqual(4096); chunks.push(bytes); }
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(expected);
    if (mode === "explicit-crypt") {
      const saved = []; for await (const bytes of saveRetainedDocumentChunks(document, storage)) saved.push(bytes);
      expect(new Uint8Array(Buffer.concat(saved))).toEqual(PdfDocument.load(input, { password: "reader" }).save());
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("admits object and stream budgets before parsing or pulling payloads", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); let parsed = 0, pulled = 0;
  const document = { crossReference: { index: { async *entries() { yield { objectNumber: 1, type: "uncompressed" }; } } }, objects: {
    async get() { parsed++; return { value: cosDict({}), stream: { start: 0, end: 100 } }; },
    async *decodeStream() { pulled++; yield new Uint8Array(100); },
  } } as unknown as PdfRetainedDocument;
  const objects = retainedCosObjects(document, { fs: fs, directory: "/scratch" }, { maxObjects: 0 });
  await expect(objects.next()).rejects.toThrow("count limit"); expect(parsed).toBe(0); expect(pulled).toBe(0);
  await expect(retainedCosObjects(document, { fs: fs, directory: "/scratch" }, { maxStreamBytes: 99 }).next()).rejects.toThrow("stream byte limit"); expect(parsed).toBe(1); expect(pulled).toBe(0);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("cancels raw payload iteration cooperatively and closes the producer", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const controller = new AbortController(), reason = new Error("cancel raw rewrite"); let pulled = 0, closed = false;
  const document = { crossReference: { index: { async *entries() { yield { objectNumber: 1, type: "uncompressed" }; } } }, objects: {
    async get() { return { value: cosDict({}), stream: { start: 0, end: 10000 } }; },
    async *decodeStream() { try { const bytes = Uint8Array.of(1); for (let i = 0; i < 10000; i++) { pulled++; yield bytes; } } finally { closed = true; } },
  } } as unknown as PdfRetainedDocument;
  const objects = retainedCosObjects(document, { fs: fs, directory: "/scratch" }, { signal: controller.signal }), timer = setTimeout(() => controller.abort(reason), 0);
  try { await expect((async () => { for await (const object of objects) for await (const ignored of object.stream!.chunks) void ignored; })()).rejects.toBe(reason); }
  finally { clearTimeout(timer); await objects.return(); }
  expect(pulled).toBeLessThan(10000); expect(closed).toBe(true);
});

it.each([65536, 262144].flatMap(length => (["preserve", "compress", "uncompress"] as const).flatMap(streamMode => [false, true].map(incompressible => ({ length, streamMode, incompressible } as const)))))("stages $length bytes in $streamMode mode (incompressible=$incompressible) with bounded writes and releases early-return backing", async ({ length, streamMode, incompressible }) => {
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs); await mkdirFusePath(fs, "/scratch"); let outstanding = 0, peak = 0, writes = 0, closed = false, pulled = 0;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole file operation forbidden"); };
    if (key === "write") return async (...args: Parameters<NonNullable<typeof owner.write>>) => {
      const bytes=args[3];expect(outstanding).toBe(0);outstanding+=bytes.length;peak=Math.max(peak,outstanding);writes++;expect(bytes.buffer.byteLength).toBeLessThanOrEqual(65536);
      try{await Promise.resolve();return await owner.write!(...args);}finally{outstanding-=bytes.length;}
    };
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const expected = incompressible ? randomFillSync(new Uint8Array(length)) : Uint8Array.from({ length }, (_, at) => Math.floor(at / 1024) % 251);
  const document = { encryption: {}, crossReference: { index: { async *entries() { yield { objectNumber: 1, type: "uncompressed" }; pulled++; yield { objectNumber: 2, type: "uncompressed" }; } } }, objects: {
    async get() { return { value: cosDict({}), stream: { start: 0, end: length + 32 } }; },
    async *decodeStream() { try { const bytes = new Uint8Array(1024); for (let at = 0; at < length; at += bytes.length) { bytes.set(expected.subarray(at, at + bytes.length)); yield bytes; } } finally { closed = true; } },
  } } as unknown as PdfRetainedDocument;
  const objects = retainedCosObjects(document, { fs:guarded, directory: "/scratch" }, { streamMode });
  try {
    const first = await objects.next(); if (first.done) throw new Error("missing object"); if (streamMode !== "compress") expect(first.value.stream!.length).toBe(length);
    let read = 0; const payload = streamMode === "compress" ? inflateChunks(first.value.stream!.chunks) : first.value.stream!.chunks; for await (const bytes of payload) { for (const byte of bytes) if (byte !== expected[read++]) throw new Error("Decrypted bytes changed"); await Promise.resolve(); }
    expect(read).toBe(length); if ((streamMode === "preserve" && length <= 65536) || (streamMode === "compress" && !incompressible)) expect(writes).toBe(0); else expect(writes).toBeGreaterThan(0); expect(peak).toBeLessThanOrEqual(65536); expect(pulled).toBe(0); expect(closed).toBe(true);
  } finally { await objects.return(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); expect(live.size).toBe(0);
});

it.each(["producer", "write", "cancel"].flatMap(mode => (["preserve", "compress", "uncompress"] as const).map(streamMode => ({ mode, streamMode } as const))))("cleans staged objects and preserves $mode failure in $streamMode mode", async ({ mode, streamMode }) => {
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs); await mkdirFusePath(fs, "/scratch"); const controller = new AbortController(), reason = new Error("rewrite failure"); let closed = false;
  const guarded = new Proxy(fs, { get(owner, key) {
    if (key === "write" && mode === "write") return async()=>{throw reason;};
    const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
  } });
  const document = { encryption: {}, crossReference: { index: { async *entries() { yield { objectNumber: 1, type: "uncompressed" }; } } }, objects: {
    async get() { return { value: cosDict({}), stream: { start: 0, end: 1 } }; },
    async *decodeStream() { try { yield mode === "write" ? randomFillSync(new Uint8Array(131072)) : Uint8Array.of(1); if (mode === "producer") throw reason; if (mode === "cancel") controller.abort(reason); yield Uint8Array.of(2); } finally { closed = true; } },
  } } as unknown as PdfRetainedDocument;
  const objects = retainedCosObjects(document, { fs:guarded, directory: "/scratch" }, { signal: controller.signal, streamMode });
  try { await expect(objects.next()).rejects.toBe(reason); } finally { await objects.return(); }
  expect(closed).toBe(true); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]); expect(live.size).toBe(0);
});

async function* inflateChunks(chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>) {
  const codec = createByteCodec({ direction: "decode", format: "zlib", chunkSize: 4096 });
  try { for await (const chunk of chunks) yield* codec.push(chunk); }
  finally { codec.close(); }
}


it.each([512, 2048])("validates a growing %i-member compressed PDF with bounded read traffic", async count => {
  const original = PdfDocument.create(); original.addPage();
  for (let i = 0; i < count; i++) original.cos.allocateObject(cosNumber(i));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", original.save({ objectStreams: "generate" }));
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const document = await PdfRetainedDocument.open(source, storage, { xref: { index: { chunkBytes: 256, cacheBytes: 1024 } } });
  let requested = 0, visited = 0, numbers = 0;
  const read = fs.read.bind(fs);
  const spy = vi.spyOn(fs, "read").mockImplementation((...args) => { requested += args[3]; return read(...args); });
  try {
    for await (const object of retainedCosObjects(document, storage)) {
      visited++;
      if (object.value.kind === "number") { expect(object.value.value).toBe(numbers); numbers++; }
      if (object.stream) for await (const ignored of object.stream.chunks) void ignored;
    }
    expect(numbers).toBe(count);
    expect(visited).toBe(document.crossReference.index.size - 1);
    expect(requested).toBeLessThan(count * 1024);
  } finally { spy.mockRestore(); await document.close(); await source.close(); await fs.destroy(); }
});

it("does not timer-delay short cached object copying", async () => {
  const pdf = PdfDocument.create(); pdf.addPage();
  for (let i = 0; i < 64; i++) pdf.cos.allocateObject(cosNumber(i));
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input", serializeCosDocument({ objects: [...pdf.cos.objects.values()], rootRef: pdf.cos.rootRef! }));
  const source = await PdfFileSource.open(fs, "/input"), storage = { fs, directory: "/" };
  const document = await PdfRetainedDocument.open(source, storage);
  const clock = vi.spyOn(performance, "now").mockReturnValue(0), timer = vi.spyOn(globalThis, "setTimeout");
  try {
    let count = 0; for await (const object of retainedCosObjects(document, storage)) { count++; expect(object.objectNumber).toBeGreaterThan(0); }
    expect(count).toBeGreaterThan(64); expect(timer).not.toHaveBeenCalled();
  } finally { timer.mockRestore(); clock.mockRestore(); await document.close(); await source.close(); }
});
