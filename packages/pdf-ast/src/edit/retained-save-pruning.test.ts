import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { cosArray, cosDict, cosRef, cosStream, dictSet } from "../ast.js";
import { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import { parseCosDocument } from "../cos/parser.js";
import { encryptCosDocument } from "../cos/security.js";
import { PdfFileSource } from "../source.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

it.each([false, true])("copies only surviving stream payloads into final saving with pruning=%s", async removeUnreferencedObjects => {
  const original = PdfDocument.create();
  original.addPage([100, 200]).drawText("Kept text", { x: 10, y: 20 });
  const payload = new Uint8Array(4096).fill(173);
  const orphan = original.cos.allocateObject(cosStream(payload, { compress: false }));
  const kept = original.cos.allocateObject(cosStream(Uint8Array.of(1, 2, 3), { compress: false }));
  const alias = original.cos.allocateObject(kept);
  const catalog = original.cos.resolveDict(original.cos.rootRef)!;
  // Exercise non-page roots, aliases, cycles, and stale generations together.
  dictSet(catalog, "Metadata", alias);
  dictSet(catalog, "AcroForm", cosDict({ AP: kept }));
  dictSet(catalog, "Names", cosDict({ EmbeddedFiles: cosArray([kept]) }));
  dictSet(catalog, "Stale", cosRef(orphan.objectNumber, 1));
  const orphanObject = original.cos.objects.get(orphan.objectNumber)!;
  if (orphanObject.value.kind === "stream") dictSet(orphanObject.value.dict, "Self", orphan);
  const trailerOnly = original.cos.allocateObject(cosStream(Uint8Array.of(4, 5), { compress: false }));
  const trailer = cosDict({ ApplicationData: trailerOnly });
  const input = original.save();
  const buffered = PdfDocument.load(input);
  buffered.cos.trailer = trailer;
  const expected = buffered.save({ removeUnreferencedObjects });
  const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" }, store = new PdfMutableObjectStore(storage);
  for (const object of parseCosDocument(input).objects.values()) await store.set(object.value.kind === "stream"
    ? { ...object, value: object.value.dict, stream: { length: object.value.rawBytes.length, chunks: [object.value.rawBytes] } } : object);
  const document = await PdfRetainedDocument.openStore(store, storage, { rootRef: original.cos.rootRef, infoRef: original.cos.infoRef!, trailer });
  const transferred = new Map<number, number>(), set = PdfMutableObjectStore.prototype.set;
  const spy = vi.spyOn(PdfMutableObjectStore.prototype, "set").mockImplementation(async function (this: PdfMutableObjectStore, object) {
    if (!object.stream) return set.call(this, object);
    const stream = object.stream;
    async function* chunks() {
      for await (const bytes of stream.chunks) {
        transferred.set(object.objectNumber, (transferred.get(object.objectNumber) ?? 0) + bytes.length);
        yield bytes;
      }
    }
    return set.call(this, { ...object, stream: { ...stream, chunks: chunks() } });
  });
  try {
    const chunks = [];
    for await (const bytes of saveRetainedDocumentChunks(document, storage, { removeUnreferencedObjects })) chunks.push(bytes);
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(expected);
    expect(transferred.get(kept.objectNumber)).toBe(3);
    expect(transferred.get(trailerOnly.objectNumber)).toBe(2);
    expect(transferred.get(orphan.objectNumber) ?? 0).toBe(removeUnreferencedObjects ? 0 : payload.length);
  } finally { spy.mockRestore(); await document.close(); await store.close(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
  await fs.destroy();
});

it("retains logical pages and inline trailer information outside the catalog graph", async () => {
  const original = PdfDocument.create();
  const page = original.addPage([100, 200]); page.drawText("Logical page", { x: 10, y: 20 });
  const input = original.save(), parsed = parseCosDocument(input);
  const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" }, store = new PdfMutableObjectStore(storage);
  for (const object of parsed.objects.values()) await store.set(object.value.kind === "stream"
    ? { ...object, value: object.value.dict, stream: { length: object.value.rawBytes.length, chunks: [object.value.rawBytes] } } : object);
  const root = (await store.get(original.cos.rootRef.objectNumber))!;
  if (root.value.kind !== "dict") throw new Error("Missing catalog");
  root.value.entries.length = 0;
  await store.set(root);
  const attachment = await store.allocate();
  await store.set({ objectNumber: attachment.objectNumber, generationNumber: 0, value: cosDict({}), stream: { length: 3, chunks: [Uint8Array.of(7, 8, 9)] } });
  const document = await PdfRetainedDocument.openStore(store, storage, { rootRef: original.cos.rootRef,
    pageReferences: async function* () { yield page.ref; } });
  dictSet(document.crossReference.trailer!, "Info", cosDict({ ApplicationData: attachment }));
  try {
    const outputs = [];
    for (const removeUnreferencedObjects of [false, true]) {
      const chunks = [];
      for await (const bytes of saveRetainedDocumentChunks(document, storage, { removeUnreferencedObjects })) chunks.push(bytes);
      outputs.push(new Uint8Array(Buffer.concat(chunks)));
    }
    const expected = PdfDocument.load(outputs[0]!).save({ removeUnreferencedObjects: true });
    expect(outputs[1]).toEqual(expected);
    const saved = PdfDocument.load(outputs[1]!);
    expect(saved.getPageCount()).toBe(1);
    expect(saved.cos.objects.get(attachment.objectNumber)?.value).toMatchObject({ kind: "stream", rawBytes: Uint8Array.of(7, 8, 9) });
  } finally { await document.close(); await store.close(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
  await fs.destroy();
});

it.each(["short", "excess", "read", "cancel"])("still validates discarded payloads and cleans final saving on %s", async mode => {
  const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" }, store = new PdfMutableObjectStore(storage);
  const rootRef = await store.allocate(cosDict({})), orphan = await store.allocate();
  await store.set({ objectNumber: orphan.objectNumber, generationNumber: 0, value: cosDict({}), stream: { length: 2, chunks: [Uint8Array.of(1, 2)] } });
  const document = await PdfRetainedDocument.openStore(store, storage, { rootRef });
  const controller = new AbortController(), reason = new Error("discarded payload failure");
  let consumed = false;
  const spy = vi.spyOn(document.objects, "decodeStream").mockImplementation(async function* () {
    consumed = true;
    if (mode === "read") throw reason;
    if (mode === "cancel") controller.abort(reason);
    yield new Uint8Array(mode === "short" ? 1 : 3);
  });
  try {
    const save = async () => { for await (const ignored of saveRetainedDocumentChunks(document, storage, { removeUnreferencedObjects: true, signal: controller.signal })) void ignored; };
    if (mode === "read" || mode === "cancel") await expect(save()).rejects.toBe(reason);
    else await expect(save()).rejects.toThrow(mode === "short" ? "Incomplete mutable PDF stream bytes" : "Excess mutable PDF stream bytes");
    expect(consumed).toBe(true);
  } finally { spy.mockRestore(); await document.close(); await store.close(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
  await fs.destroy();
});

it.each(["encrypted", "object-streams", "linearized"])("preserves exact pruned output from %s input", async mode => {
  const original = PdfDocument.create(); original.addPage().drawText("Preserved", { x: 10, y: 20 });
  original.cos.allocateObject(cosStream(new Uint8Array(1024).fill(123), { compress: false }));
  let input = original.save({ objectStreams: mode === "object-streams" ? "generate" : "preserve", linearize: mode === "linearized" });
  if (mode === "encrypted") input = encryptCosDocument(parseCosDocument(input), { userPassword: "reader", ownerPassword: "owner" });
  const expected = PdfDocument.load(input, { password: "reader" }).save({ removeUnreferencedObjects: true, linearize: mode === "linearized" });
  const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" };
  await writeFuseFile(fs, "/input", input);
  const directory = await readFuseDirectory(fs, "/");
  const source = await PdfFileSource.open(fs, "/input"), document = await PdfRetainedDocument.open(source, storage, { password: "reader" });
  try {
    const chunks = [];
    for await (const bytes of saveRetainedDocumentChunks(document, storage, { removeUnreferencedObjects: true })) chunks.push(bytes);
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(expected);
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/")).toEqual(directory);
  await fs.destroy();
});
