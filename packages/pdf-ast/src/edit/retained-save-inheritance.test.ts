import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosRef, dictGet } from "../ast.js";
import { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import { parseCosDocument } from "../cos/parser.js";
import { serializeCosDocument } from "../cos/writer.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { saveRetainedDocumentChunks } from "./retained-save.js";

it.each([16, 64])("bounds parsed parent Kids work when saving %s stored pages", async count => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const storage = { fs, directory: "/scratch" }, store = new PdfMutableObjectStore(storage);
  await store.set({ objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }) });
  await store.set({ objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Count: cosNumber(count), Kids: cosArray(Array.from({ length: count }, (_, i) => cosRef(i + 3))) }) });
  for (let i = 0; i < count; i++) await store.set({ objectNumber: i + 3, generationNumber: 0, value: cosDict({ Type: cosName("Page"), Parent: cosRef(2), MediaBox: cosArray([0, 0, 100, 200].map(value => cosNumber(value))), Resources: cosDict({}) }) });
  const document = await PdfRetainedDocument.openStore(store, storage, { rootRef: cosRef(1) });
  let parsedKids = 0;
  const get = PdfMutableObjectStore.prototype.get;
  const spy = vi.spyOn(PdfMutableObjectStore.prototype, "get").mockImplementation(async function (this: PdfMutableObjectStore, ...args) {
    const object = await get.apply(this, args);
    const kids = object?.value.kind === "dict" ? dictGet(object.value, "Kids") : undefined;
    if (kids?.kind === "array") parsedKids += kids.items.length;
    return object;
  });
  try {
    const chunks = []; for await (const bytes of saveRetainedDocumentChunks(document, storage)) chunks.push(bytes);
    expect(PdfDocument.load(new Uint8Array(Buffer.concat(chunks))).getPageCount()).toBe(count);
    expect(parsedKids).toBeLessThanOrEqual(count * 12);
  } finally { spy.mockRestore(); await document.close(); await store.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["nested", "alias", "cycle", "depth", "cancel", "mutated-parent"])("preserves %s inheritance and releases caller backing", async mode => {
  const { dictDelete, dictSet } = await import("../ast.js");
  const original = PdfDocument.create(); original.addPage([100, 200]); original.addPage([100, 200]); original.addPage([100, 200]);
  const rootRef = dictGet(original.cos.resolveDict(original.cos.rootRef)!, "Pages")!, root = original.cos.resolveDict(rootRef)!;
  const box = original.cos.allocateObject(cosArray([5, 10, 100, 200].map(value => cosNumber(value))));
  const font = original.cos.allocateObject(cosDict({ F1: original.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") })) }));
  dictSet(root, "MediaBox", box); dictSet(root, "Resources", original.cos.allocateObject(cosDict({ Font: font })));
  const parent = original.cos.allocateObject(cosDict({ Type: cosName("Pages"), Parent: rootRef, Kids: cosArray(original.getPages().map(page => page.ref)), Count: cosNumber(3),
    ...(mode === "cycle" ? {} : { CropBox: box, Rotate: original.cos.allocateObject(cosNumber(90)) }) }));
  dictSet(root, "Kids", cosArray([parent]));
  const alias = mode === "alias" ? original.cos.allocateObject(parent) : parent;
  for (const page of original.getPages()) {
    dictDelete(page.dict, "MediaBox"); dictDelete(page.dict, "Resources"); dictSet(page.dict, "Parent", alias);
  }
  if (mode === "cycle") dictSet(root, "Parent", parent);
  // A page can itself be an inheritance parent. Later edits must see an
  // earlier edit's mutation even after its old attributes have been projected.
  if (mode === "mutated-parent") for (const index of [1, 2]) dictSet(original.getPage(index).dict, "Parent", original.getPage(0).ref);
  const rotations = mode === "mutated-parent" ? [
    { pageIndex: 1, degrees: 90, relative: true },
    { pageIndex: 0, degrees: 90, relative: true },
    { pageIndex: 2, degrees: 90, relative: true },
  ] : [];
  const input = serializeCosDocument({ objects: [...original.cos.objects.values()], rootRef: original.cos.rootRef, infoRef: original.cos.infoRef });
  const buffered = PdfDocument.load(input);
  for (const edit of rotations) { const page = buffered.getPage(edit.pageIndex); page.setRotation(((page.getRotation() + edit.degrees) % 360) as 0 | 90 | 180 | 270); }
  const expected = mode === "depth" || mode === "cancel" ? undefined : buffered.save();
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const storage = { fs, directory: "/scratch" }, store = new PdfMutableObjectStore(storage);
  for (const object of parseCosDocument(input).objects.values()) await store.set(object.value.kind === "stream"
    ? { ...object, value: object.value.dict, stream: { length: object.value.rawBytes.length, chunks: [object.value.rawBytes] } } : object);
  const document = await PdfRetainedDocument.openStore(store, storage, { rootRef: original.cos.rootRef, infoRef: original.cos.infoRef! });
  const controller = new AbortController(), reason = new Error("cancel inheritance");
  const set = PdfMutableObjectStore.prototype.set;
  const spy = vi.spyOn(PdfMutableObjectStore.prototype, "set").mockImplementation(async function (this: PdfMutableObjectStore, object) {
    await set.call(this, object);
    if (mode === "cancel" && object.objectNumber === parent.objectNumber && object.value.kind === "dict" && !dictGet(object.value, "Kids")) controller.abort(reason);
  });
  try {
    const save = async () => { const chunks = []; for await (const bytes of saveRetainedDocumentChunks(document, storage, { rotations, signal: controller.signal, ...(mode === "depth" ? { maxRecursionDepth: 2 } : {}) })) chunks.push(bytes); return new Uint8Array(Buffer.concat(chunks)); };
    if (mode === "depth") await expect(save()).rejects.toThrow("inheritance depth limit");
    else if (mode === "cancel") await expect(save()).rejects.toBe(reason);
    else expect(await save()).toEqual(expected);
  } finally { spy.mockRestore(); await document.close(); await store.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
