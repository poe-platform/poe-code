import { PdfObjectIndex } from "../cos/object-index.js";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { cosArray, cosDict, cosName, cosString, dictGet, dictSet, type PdfCosDict } from "../ast.js";
import { editRetainedDocument } from "./retained-graph.js";

// Exercise real spill/error paths with small windows instead of requiring
// production-sized fixtures just to exceed the resident index window.
beforeEach(() => {
  const build = PdfObjectIndex.build;
  vi.spyOn(PdfObjectIndex, "build").mockImplementation((input, storage, options) =>
    build(input, storage, { ...options, chunkBytes: 64 }));
});
afterEach(() => vi.restoreAllMocks());

it.each([256, 512])("stages %i generated nested bookmarks with bounded caller writes", async count => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  const original = PdfDocument.create(); original.addPage(); await writeFuseFile(fs, "/input", original.save());
  let outstanding = 0, writes = 0;
  const guarded = {...fs, write: async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
          expect(outstanding).toBe(0); expect(args[3].buffer.byteLength).toBeLessThanOrEqual(65536); outstanding += args[3].length; writes++;
          try { await Promise.resolve(); return await fs.write!(...args); } finally { outstanding -= args[3].length; }
        }};
  const source = await PdfFileSource.open(guarded, "/input"), storage = { fs:guarded, directory: "/scratch" }, document = await PdfRetainedDocument.open(source, storage);
  try {
    async function* bookmarks() { for (let i = 0; i < count; i++) yield { title: `Title ${i}`, level: i + 1, pageNumber: i + 1 }; }
    const edited = await editRetainedDocument(document, storage, { bookmarks: bookmarks() });
    try {
      const catalog = await edited.document.lookup(edited.document.crossReference.rootRef);
      const outlines = await edited.document.lookup(dictGet(catalog!.value as PdfCosDict, "Outlines"));
      let cursor = dictGet(outlines!.value as PdfCosDict, "First");
      for (let index = 0; index < count; index++) {
        const item = await edited.document.lookup(cursor);
        expect(dictGet(item!.value as PdfCosDict, "Title")).toMatchObject({ kind: "string" });
        expect(dictGet(item!.value as PdfCosDict, "Dest")).toMatchObject({ kind: "array", items: [{ kind: "ref", objectNumber: (await edited.getPage(0)).reference!.objectNumber }, { kind: "name" }, { kind: "null" }, { kind: "null" }, { kind: "null" }] });
        cursor = dictGet(item!.value as PdfCosDict, "First");
      }
      expect(cursor).toBeUndefined(); expect(writes).toBeGreaterThan(0); expect(outstanding).toBe(0);
    } finally { await edited.close(); }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["producer", "cancel", "depth", "invalid", "write"])("closes bookmark backing after %s failure", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const original = PdfDocument.create(); original.addPage(); await writeFuseFile(fs, "/input", original.save());
  const controller = new AbortController(), reason = new Error("bookmark failure"); let failWrites = false, finalized = false;
  const guarded = {...fs, write: async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => { if (failWrites) throw reason; return fs.write!(...args); }};
  const source = await PdfFileSource.open(guarded, "/input"), storage = { fs:guarded, directory: "/scratch" }, document = await PdfRetainedDocument.open(source, storage);
  const baseline = await readFuseDirectory(fs, "/scratch");
  async function* bookmarks() {
    try {
      yield { title: "First", level: 1, pageNumber: 1 };
      if (mode === "producer") throw reason;
      if (mode === "cancel") controller.abort(reason);
      if (mode === "write") failWrites = true;
      for (let index = 0; index < 512; index++) yield { title: "Next", level: mode === "invalid" ? NaN : index + 2, pageNumber: 1 };
    } finally { finalized = true; }
  }
  try {
    const promise = editRetainedDocument(document, storage, { bookmarks: bookmarks(), signal: controller.signal, ...(mode === "depth" ? { maxRecursionDepth: 8 } : {}) });
    if (mode === "depth") await expect(promise).rejects.toMatchObject({ code: "E_LIMIT" });
    else if (mode === "invalid") await expect(promise).rejects.toBeInstanceOf(RangeError);
    else await expect(promise).rejects.toBe(reason);
    expect(finalized).toBe(true); expect(await readFuseDirectory(fs, "/scratch")).toEqual(baseline);
  } finally { failWrites = false; await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["empty", "no-pages", "inline-page"])("preserves %s bookmark editing semantics", async mode => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); const original = PdfDocument.create();
  if (mode !== "no-pages") original.addPage();
  const catalog = original.cos.resolveDict(original.cos.rootRef)!;
  dictSet(catalog, "Outlines", original.cos.allocateObject(cosDict({ Type: cosName("Outlines"), Marker: cosString("existing") })));
  if (mode === "inline-page") {
    const pages = original.cos.resolveDict(dictGet(catalog, "Pages"))!;
    dictSet(pages, "Kids", cosArray([original.getPage(0).pageDict]));
  }
  const { serializeCosDocument } = await import("../cos/writer.js");
  await writeFuseFile(fs, "/input", serializeCosDocument({ objects: [...original.cos.objects.values()], rootRef: original.cos.rootRef, infoRef: original.cos.infoRef }));
  const source = await PdfFileSource.open(fs, "/input"), storage = { fs: fs, directory: "/scratch" }, document = await PdfRetainedDocument.open(source, storage);
  try {
    const edited = await editRetainedDocument(document, storage, { ...(mode === "inline-page" ? { pageLabels: [{ index: 0, style: "D" as const }] } : {}), bookmarks: mode === "empty" ? [] : [{ title: "New", level: 1, pageNumber: 1 }] });
    try {
      const root = await edited.document.lookup(edited.document.crossReference.rootRef), outlines = await edited.document.lookup(dictGet(root!.value as PdfCosDict, "Outlines"));
      if (mode === "inline-page") {
        expect(dictGet(root!.value as PdfCosDict, "PageLabels")).toBeDefined();
        const first = await edited.document.lookup(dictGet(outlines!.value as PdfCosDict, "First"));
        expect(dictGet(first!.value as PdfCosDict, "Dest")).toMatchObject({ kind: "array", items: [{ kind: "ref", objectNumber: (await edited.getPage(0)).reference!.objectNumber }, { kind: "name" }, { kind: "null" }, { kind: "null" }, { kind: "null" }] });
      } else expect(dictGet(outlines!.value as PdfCosDict, "Marker")).toMatchObject({ kind: "string" });
    } finally { await edited.close(); }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["bookmarks", "infoUpdates"])("accepts streamed titles through %s without changing hierarchy", async mode => {
  const original = PdfDocument.create(); original.addPage();
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", original.save());
  const source = await PdfFileSource.open(fs, "/input"), storage = { fs: fs, directory: "/scratch" }, document = await PdfRetainedDocument.open(source, storage);
  const title = "café😀()".repeat(2048); let calls = 0;
  async function* chunks() { calls++; for (let at = 0; at < title.length; at += 127) yield title.slice(at, at + 127); }
  const bookmarks = [{ title: chunks, level: 1, pageNumber: 1 }, { title: "child", level: 2, pageNumber: 1 }, { title: "next", level: 1, pageNumber: 1 }];
  try {
    const edited = await editRetainedDocument(document, storage, mode === "bookmarks" ? { bookmarks } : { infoUpdates: bookmarks.map(bookmark => ({ kind: "bookmark" as const, ...bookmark })) });
    try {
      const actual = []; for await (const item of edited.document.outlineDetails()) actual.push(item);
      expect(actual).toEqual([{ title, level: 1, pageIndex: 0 }, { title: "child", level: 2, pageIndex: 0 }, { title: "next", level: 1, pageIndex: 0 }]);
      expect(calls).toBe(1);
    } finally { await edited.close(); }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});


it("keeps page-zero headings without a destination and links their children", async () => {
  const original = PdfDocument.create(); original.addPage();
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", original.save());
  const source = await PdfFileSource.open(fs, "/input"), storage = { fs, directory: "/scratch" }, document = await PdfRetainedDocument.open(source, storage);
  try {
    const edited = await editRetainedDocument(document, storage, { bookmarks: [
      { title: "Heading", level: 1, pageNumber: 0 }, { title: "Child", level: 2, pageNumber: 1 },
    ] });
    try {
      const root = await edited.document.lookup(edited.document.crossReference.rootRef);
      const outlines = await edited.document.lookup(dictGet(root!.value as PdfCosDict, "Outlines"));
      const heading = await edited.document.lookup(dictGet(outlines!.value as PdfCosDict, "First"));
      const child = await edited.document.lookup(dictGet(heading!.value as PdfCosDict, "First"));
      expect(dictGet(heading!.value as PdfCosDict, "Dest")).toBeUndefined();
      expect(dictGet(heading!.value as PdfCosDict, "A")).toBeUndefined();
      expect(dictGet(child!.value as PdfCosDict, "Parent")).toEqual(dictGet(outlines!.value as PdfCosDict, "First"));
      expect(dictGet(child!.value as PdfCosDict, "Dest")).toMatchObject({ kind: "array", items: [{ kind: "ref", objectNumber: (await edited.getPage(0)).reference!.objectNumber }, { kind: "name" }, { kind: "null" }, { kind: "null" }, { kind: "null" }] });
    } finally { await edited.close(); }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
