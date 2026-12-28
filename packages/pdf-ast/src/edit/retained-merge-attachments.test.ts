import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosDict, cosName, cosStream, cosString, decodePdfString, dictGet, dictSet, type PdfCosNode } from "../ast.js";
import { copyRetainedPagesChunks } from "./retained-page-copy.js";

const attachments = [[{ name: "shared.txt", text: "first wins" }, { name: "large.bin", text: "content".repeat(20000) }], [{ name: "shared.txt", text: "second loses" }, { name: "日本語.txt", text: "third" }]];
function attach(document: PdfDocument, rows: readonly { name: string; text: string }[]) {
  const pairs: PdfCosNode[] = [];
  for (const row of rows) {
    const stream = document.cos.allocateObject(cosStream(new TextEncoder().encode(row.text), { dict: cosDict({ Type: cosName("EmbeddedFile") }), compress: true }));
    const spec = document.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: cosString(`fallback:${row.name}`), UF: cosString(row.name), EF: cosDict({ F: stream, UF: stream }) }));
    pairs.push(cosString(row.name), spec);
  }
  const tree = document.cos.allocateObject(cosDict({ Names: cosArray(pairs) }));
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "Names", document.cos.allocateObject(cosDict({ EmbeddedFiles: tree })));
}
it.each([false, true])("merges attachment payloads and filenames with first-name precedence (encrypted=%s)", async encrypted => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const storage = { fs: fs, directory: "/scratch" }, expected = PdfDocument.create(); let closed = 0;
  async function* sources() {
    for (const rows of attachments) {
      const original = PdfDocument.create(); original.addPage([100, 100]).drawText("Page", { x: 10, y: 10 }); attach(original, rows);
      const bytes = original.save(encrypted ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : {}); expected.copyPagesFrom(PdfDocument.load(bytes, { password: "reader" }), [0]); await writeFuseFile(fs, "/input", bytes);
      const source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage, { password: "reader" });
      expected.setVersion(document.crossReference.version);
      try { yield { document, indices: [0] }; } finally { await document.close(); await source.close(); closed++; }
    }
  }
  const chunks = []; for await (const bytes of copyRetainedPagesChunks(sources(), storage, { includeAttachments: true, chunkBytes: 4096 })) { expect(closed).toBe(2); expect(bytes.byteLength).toBeLessThanOrEqual(4096); chunks.push(bytes); }
  attach(expected, [...attachments[0]!, attachments[1]![1]!]);
  const catalog = expected.cos.resolveDict(expected.cos.rootRef)!;
  const names = expected.cos.resolveDict(dictGet(catalog, "Names"))!;
  const tree = expected.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
  const pairs = expected.cos.resolveArray(dictGet(tree, "Names"))!.items;
  pairs.splice(0, 4, ...pairs.slice(2, 4), ...pairs.slice(0, 2));
  const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks))), cos = output.cos;
  expect(output.pageCount).toBe(expected.pageCount);
  const outputNames = cos.resolveDict(dictGet(cos.resolveDict(cos.rootRef)!, "Names"))!;
  const outputTree = cos.resolveDict(dictGet(outputNames, "EmbeddedFiles"))!;
  const outputPairs = cos.resolveArray(dictGet(outputTree, "Names"))!.items;
  expect(outputPairs.length).toBe(pairs.length);
  for (let i = 0; i < pairs.length; i += 2) {
    const key = outputPairs[i], expectedKey = pairs[i];
    expect(key?.kind === "string" && key.bytes).toEqual(expectedKey?.kind === "string" && expectedKey.bytes);
    const spec = cos.resolveDict(outputPairs[i + 1])!, expectedSpec = expected.cos.resolveDict(pairs[i + 1])!;
    for (const field of ["F", "UF"]) {
      const value = cos.resolve(dictGet(spec, field)), expectedValue = expected.cos.resolve(dictGet(expectedSpec, field));
      expect(value?.kind === "string" && decodePdfString(value)).toBe(expectedValue?.kind === "string" && decodePdfString(expectedValue));
    }
    const stream = cos.resolve(dictGet(cos.resolveDict(dictGet(spec, "EF"))!, "F"))!;
    const expectedStream = expected.cos.resolve(dictGet(expected.cos.resolveDict(dictGet(expectedSpec, "EF"))!, "F"))!;
    expect(stream.kind === "stream" && cos.decodeStream(stream)).toEqual(expectedStream.kind === "stream" && expected.cos.decodeStream(expectedStream));
  }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("yields to cancellation while collecting many small attachments", async () => {
  const { PdfMergeAttachments } = await import("./retained-merge-attachments.js");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const controller = new AbortController(), reason = new Error("cancel attachments");
  let closed = false, produced = 0;
  const document = { async *attachments() { try { for (let i = 0; i < 1000; i++) { produced++; yield { index: i, name: `${i}.txt`, contents: async function* () { yield Uint8Array.of(65); } }; } } finally { closed = true; } } } as unknown as PdfRetainedDocument;
  const pending = new PdfMergeAttachments({ fs: fs, directory: "/scratch" }, controller.signal), timer = setTimeout(() => controller.abort(reason), 0);
  try { await expect(pending.append(document)).rejects.toBe(reason); }
  finally { clearTimeout(timer); await pending.close(); }
  expect(closed).toBe(true); expect(produced).toBeLessThan(1000); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("cancels final attachment allocation without leaking backing", async () => {
  const { PdfMergeAttachments } = await import("./retained-merge-attachments.js"), { PdfMutableObjectStore } = await import("../cos/mutable-object-store.js");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const storage = { fs: fs, directory: "/scratch" }, controller = new AbortController(), reason = new Error("cancel final attachments");
  const document = { async *attachments() { for (let i = 0; i < 200; i++) yield { index: i, name: `${i}.txt`, contents: async function* () { yield Uint8Array.of(65); } }; } } as unknown as PdfRetainedDocument;
  const pending = new PdfMergeAttachments(storage, controller.signal), target = new PdfMutableObjectStore(storage, { signal: controller.signal });
  let allocated = 0; const allocate = target.allocate.bind(target); target.allocate = async value => { allocated++; return allocate(value); };
  try {
    await pending.append(document); const timer = setTimeout(() => controller.abort(reason), 0);
    try { await expect(pending.finish(target, cosDict({}))).rejects.toBe(reason); expect(allocated).toBeLessThan(400); } finally { clearTimeout(timer); }
  } finally { await pending.close(); await target.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["producer", "write"])("preserves %s errors and closes suspended attachment contents", async mode => {
  const { PdfMergeAttachments } = await import("./retained-merge-attachments.js");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const reason = new Error("attachment failure"); let closed = false;
  const guarded = {...fs, write: async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => { if (mode !== "write") return fs.write!(...args);  throw reason; }};
  const document = { async *attachments() { yield { index: 0, name: "generated", contents: async function* () {
    try { const bytes = new Uint8Array(4096); let state = 13; for (let i = 0; i < 100; i++) { for (let at = 0; at < bytes.length; at++) { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; bytes[at] = state >>> 24; } yield bytes; if (mode === "producer") throw reason; } }
    finally { closed = true; }
  } }; } } as unknown as PdfRetainedDocument;
  const pending = new PdfMergeAttachments({ fs:guarded, directory: "/scratch" }, new AbortController().signal);
  try { await expect(pending.append(document)).rejects.toBe(reason); } finally { await pending.close(); }
  expect(closed).toBe(true); expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([65536, 262144])("streams %i generated attachment bytes through bounded storage writes", async length => {
  const { PdfMergeAttachments } = await import("./retained-merge-attachments.js"), { PdfMutableObjectStore } = await import("../cos/mutable-object-store.js"), { createCompressionCodec } = await import("@poe-code/compression");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); let outstanding = 0, peak = 0, started = 0;
  const guarded = {...fs, write: async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
          expect(outstanding).toBe(0); outstanding += args[3].length; peak = Math.max(peak, outstanding); expect(args[3].buffer.byteLength).toBeLessThanOrEqual(16384);
          try { await Promise.resolve(); return await fs.write!(...args); } finally { outstanding -= args[3].length; }
        }};
  const storage = { fs:guarded, directory: "/scratch" }, signal = new AbortController().signal, pending = new PdfMergeAttachments(storage, signal), target = new PdfMutableObjectStore(storage);
  const document = { async *attachments() {
    for (let duplicate = 0; duplicate < 2; duplicate++) yield { index: duplicate, name: "reused", contents: async function* () {
      started++; const bytes = new Uint8Array(1024); let state = 17;
      for (let at = 0; at < length; at += bytes.length) { for (let i = 0; i < bytes.length; i++) { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; bytes[i] = state >>> 24; } yield bytes; }
    } };
  } } as unknown as PdfRetainedDocument;
  try {
    await pending.append(document); await pending.finish(target, cosDict({})); expect(started).toBe(1);
    const object = (await target.get(1))!, { CodecReader, codec } = createCompressionCodec();
    async function* encoded() { yield* object.stream!.chunks; }
    const reader = new CodecReader(encoded(), signal); let total = 0, state = 17;
    try { for await (const bytes of codec(reader, { mode: "inflate-zlib", chunkSize: 4096 }, signal)) {
      for (const byte of bytes) { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; if (byte !== state >>> 24) throw new Error("payload changed"); }
      total += bytes.length; await Promise.resolve();
    } } finally { await reader.close(); }
    expect(total).toBe(length); expect(peak).toBeLessThanOrEqual(16384); expect(peak).toBeGreaterThan(0);
  } finally { await pending.close(); await target.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["direct", "indirect", "absent"])("preserves %s attachment metadata after closing source documents", async mode => {
  const { cosNumber } = await import("../ast.js");
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const storage = { fs, directory: "/scratch" };
  async function* sources() {
    for (const name of ["first", "second"]) {
      const original = PdfDocument.create(); original.addPage(); attach(original, [{ name, text: name }]);
      const cos = original.cos, catalog = cos.resolveDict(cos.rootRef)!;
      const tree = cos.resolveDict(dictGet(cos.resolveDict(dictGet(catalog, "Names"))!, "EmbeddedFiles"))!;
      const spec = cos.resolveDict(cos.resolveArray(dictGet(tree, "Names"))!.items[1])!;
      const stream = cos.resolve(dictGet(cos.resolveDict(dictGet(spec, "EF"))!, "F"))!;
      if (stream.kind !== "stream") throw new Error("Missing attachment");
      const value = (node: PdfCosNode) => mode === "indirect" ? cos.allocateObject(node) : node;
      if (mode !== "absent") {
        dictSet(spec, "Desc", value(cosString(`Description ${name}`)));
        dictSet(stream.dict, "Subtype", value(cosName("text/plain")));
        dictSet(stream.dict, "Params", value(cosDict({ Size: value(cosNumber(name.length)), CreationDate: value(cosString("D:20260101000000Z")) })));
      }
      await writeFuseFile(fs, "/input", original.save());
      const source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage);
      try { yield { document, indices: [0] }; } finally { await document.close(); await source.close(); }
    }
  }
  const chunks = []; for await (const bytes of copyRetainedPagesChunks(sources(), storage, { includeAttachments: true })) chunks.push(bytes);
  const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks))), cos = output.cos;
  const catalog = cos.resolveDict(cos.rootRef)!, tree = cos.resolveDict(dictGet(cos.resolveDict(dictGet(catalog, "Names"))!, "EmbeddedFiles"))!;
  const pairs = cos.resolveArray(dictGet(tree, "Names"))!.items;
  for (let index = 0; index < 2; index++) {
    const name = ["first", "second"][index]!, spec = cos.resolveDict(pairs[index * 2 + 1])!;
    const stream = cos.resolve(dictGet(cos.resolveDict(dictGet(spec, "EF"))!, "F"))!;
    if (stream.kind !== "stream") throw new Error("Missing attachment");
    expect(new TextDecoder().decode(cos.decodeStream(stream))).toBe(name);
    const description = cos.resolve(dictGet(spec, "Desc")), subtype = cos.resolve(dictGet(stream.dict, "Subtype"));
    const params = cos.resolveDict(dictGet(stream.dict, "Params"));
    if (mode === "absent") { expect(description).toBeUndefined(); expect(subtype).toBeUndefined(); expect(params).toBeUndefined(); }
    else {
      expect(description?.kind === "string" && description.bytes).toEqual(cosString(`Description ${name}`).bytes);
      expect(subtype?.kind === "name" && subtype.decoded).toBe("text/plain");
      const date = cos.resolve(dictGet(params!, "CreationDate")), size = cos.resolve(dictGet(params!, "Size"));
      expect(date?.kind === "string" && date.bytes).toEqual(cosString("D:20260101000000Z").bytes);
      expect(size?.kind === "number" && size.value).toBe(name.length);
    }
  }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
