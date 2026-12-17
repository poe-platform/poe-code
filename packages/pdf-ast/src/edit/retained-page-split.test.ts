import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfMutableObjectStore } from "../cos/mutable-object-store.js";
import { cosArray, cosDict, cosName, cosNumber, cosString, dictDelete, dictGet, dictSet } from "../ast.js";
import { copyRetainedPageChunks, splitRetainedPagesChunks } from "./retained-page-copy.js";

function pdf(count: number) {
  const document = PdfDocument.create(); document.setTitle("Split source");
  for (let index = 0; index < count; index++) {
    const page = document.addPage([100, 200]);
    page.drawText(`Page ${index}`, { x: 10, y: 20 });
    dictSet(page.dict, "Rotate", cosNumber(index % 4 * 90));
  }
  const first = document.getPage(0), parent = document.cos.resolveDict(dictGet(first.dict, "Parent"))!;
  for (const key of ["Resources", "MediaBox"]) {
    dictSet(parent, key, dictGet(first.dict, key)!);
    for (let index = 0; index < count; index++) dictDelete(document.getPage(index).dict, key);
  }
  dictSet(parent, "CropBox", cosArray([1, 2, 99, 198].map(value => cosNumber(value))));
  for (let index = 0; index < count; index++) {
    const page = document.getPage(index);
    dictSet(page.dict, "Annots", cosArray([cosDict({ Subtype: cosName("Link"),
      Dest: cosArray([document.getPage((index + 1) % count).ref, cosName("Fit")]),
      Rect: cosArray([1, 2, 30, 40].map(value => cosNumber(value))) })]));
  }
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "PageLabels", cosDict({
    Nums: cosArray([cosNumber(0), cosDict({ S: cosName("D"), P: cosString("Page-"), St: cosNumber(3) })])
  }));
  return document.save();
}

async function fixture(count = 4) {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", pdf(count));
  const storage = { fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const document = await PdfRetainedDocument.open(source, storage);
  return { fs, storage, source, document, async close() {
    await document.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  } };
}
async function bytes(chunks: AsyncIterable<Uint8Array>) {
  const output = []; for await (const chunk of chunks) output.push(chunk);
  return new Uint8Array(Buffer.concat(output));
}
const options = { preserveInfo: true, preserveCatalog: true, selectPageLabels: true };

for (const indices of [[0], [1, 2], [0, 1, 2, 3], [3, 0, 3], []]) {
  it(`shares one index and preserves exact output bytes for selection ${indices}`, async () => {
    const f = await fixture(), expected = [];
    for (const index of indices) expected.push(await bytes(copyRetainedPageChunks(f.document, index, f.storage, options)));
    const pages = vi.spyOn(f.document, "pages"), before = await readFuseDirectory(f.fs, "/scratch");
    const actual = [];
    try {
      for await (const output of splitRetainedPagesChunks(f.document, indices, f.storage, options)) {
        actual.push(await bytes(output.chunks));
        const parsed = PdfDocument.load(actual.at(-1)!);
        expect(parsed.pageCount).toBe(1);
        expect(parsed.extractText()).toContain(`Page ${output.index}`);
      }
      expect(actual).toEqual(expected);
      expect(pages).toHaveBeenCalledTimes(indices.length ? 1 : 0);
      expect(await readFuseDirectory(f.fs, "/scratch")).toEqual(before);
    } finally { pages.mockRestore(); await f.close(); }
  });
}

for (const failure of ["index", "index-cleanup", "abort", "limit", "return", "write"] as const) {
  it(`releases the scoped index and output stores after ${failure}`, async () => {
    const f = await fixture(), before = await readFuseDirectory(f.fs, "/scratch"), reason = new Error("split failed");
    const controller = new AbortController();
    const split = splitRetainedPagesChunks(f.document, [0, 1, 2], f.storage, { ...options, signal: controller.signal,
      ...(failure === "limit" ? { maxOutputBytes: 1 } : {}) });
    const set = PdfMutableObjectStore.prototype.set;
    let writes = 0;
    const failingStores = new Set<PdfMutableObjectStore>();
    const failing = failure.startsWith("index") ? vi.spyOn(PdfMutableObjectStore.prototype, "set").mockImplementation(async function(this: PdfMutableObjectStore, object) {
      const type = object.value.kind === "dict" ? dictGet(object.value, "Type") : undefined;
      if (type?.kind === "name" && type.decoded === "Page" && ++writes === 2) { failingStores.add(this); throw reason; }
      return set.call(this, object);
    }) : undefined;
    const close = PdfMutableObjectStore.prototype.close;
    const cleanup = failure === "index-cleanup" ? vi.spyOn(PdfMutableObjectStore.prototype, "close").mockImplementation(async function(this: PdfMutableObjectStore) {
      await close.call(this);
      if (failingStores.has(this)) throw new Error("secondary cleanup failure");
    }) : undefined;
    try {
      if (failure.startsWith("index")) await expect(split.next()).rejects.toBe(reason);
      else {
        const first = await split.next(); expect(first.done).toBe(false);
        if (first.done) throw new Error("missing split output");
        if (failure === "limit") await expect(bytes(first.value.chunks)).rejects.toThrow(/limit/i);
        else {
          if (failure === "return") await first.value.chunks.next();
          else await bytes(first.value.chunks);
          if (failure === "abort") { controller.abort(reason); await expect(split.next()).rejects.toBe(reason); }
          if (failure === "write") await expect(split.throw(reason)).rejects.toBe(reason);
        }
      }
    } finally { failing?.mockRestore(); cleanup?.mockRestore(); await split.return(); }
    expect(await readFuseDirectory(f.fs, "/scratch")).toEqual(before);
    // A scoped failure must leave the caller-owned source usable.
    expect(PdfDocument.load(await bytes(copyRetainedPageChunks(f.document, 0, f.storage))).pageCount).toBe(1);
    await f.close();
  });
}
