import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { defaultStorageCacheBytes, IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { trackAnonymousFiles } from "../testing/fuse.js";
import { PdfFileSource } from "./source.js";
import { PdfObjectIndex } from "./cos/object-index.js";
import { PdfObjectReader } from "./cos/object-reader.js";
import { PdfTextStore } from "./cos/text-store.js";
import { PdfNameIndex } from "./cos/name-index.js";
import { PdfReferenceSet } from "./cos/reference-set.js";
import { streamBidiText } from "./extract/bidi-text-stream.js";

// Exercise a changed owning byte default without copying it into PDF callers.
vi.mock("@poe-code/safe-fs/storage", async importOriginal => ({
  ...await importOriginal<typeof import("@poe-code/safe-fs/storage")>(),
  defaultStorageCacheBytes: 128 * 1024,
}));

it("inherits storage and integer-table capacities for retained text", async () => {
  const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" };
  const reference = new PagedStorage({ fs, cwd: "/", env: {}, signal: new AbortController().signal });
  const text = new PdfTextStore(storage);
  try {
    expect(Reflect.get(Reflect.get(text, "backing"), "maxPages")).toBe(Reflect.get(reference, "maxPages"));
    for (const name of ["index", "chunkIndex"]) {
      expect(Reflect.get(Reflect.get(text, name), "maxEntries")).toBe(Reflect.get(new IntegerTable(reference), "maxEntries"));
    }
    const id = await text.append("retained ".repeat(10000));
    let result = "";
    for await (const part of text.text(id)) result += part;
    expect(result).toBe("retained ".repeat(10000));
  } finally { await text.close(); await reference.close(); }
});

it.each([undefined, 32])("inherits or forwards object-stream cache bytes (%s)", async cacheBytes => {
  const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" }, live = trackAnonymousFiles(fs);
  const body = "1 0 << /Answer 42 >>";
  const source = await PdfFileSource.fromStream(fs, "/", [new TextEncoder().encode(
    `10 0 obj << /Type /ObjStm /N 1 /First 4 /Length ${body.length} >>\nstream\n${body}\nendstream\nendobj`
  )]);
  const index = await PdfObjectIndex.build([
    { objectNumber: 10, type: "uncompressed", offset: 0 },
    { objectNumber: 1, type: "compressed", objectStreamNumber: 10, indexInStream: 0 },
  ], storage);
  const reader = new PdfObjectReader(source, index, storage, cacheBytes === undefined ? {} : { chunkBytes: 16, cacheBytes });
  try {
    expect((await reader.get(1))?.value.kind).toBe("dict");
    const streams = Reflect.get(reader, "streams") as Map<number, { data: PdfFileSource; header: PdfFileSource }>;
    for (const retained of Object.values(streams.get(10)!)) {
      if (!(retained instanceof PdfFileSource)) continue;
      expect(Reflect.get(retained, "cachePages") * retained.chunkBytes).toBe(cacheBytes ?? defaultStorageCacheBytes);
    }
  } finally { await reader.close(); await index.close(); await source.close(); }
  expect(live.size).toBe(0);
});

it.each(["names", "references"])("lets %s inherit index defaults while enforcing cumulative staging", async kind => {
  const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" }, live = trackAnonymousFiles(fs);
  const build = vi.spyOn(PdfObjectIndex, "build");
  const names = new PdfNameIndex(storage, 16384), references = new PdfReferenceSet(storage, 16384);
  try {
    if (kind === "names") {
      for (let i = 0; i < 64; i++) await names.intern(`name-${i}`);
      expect(await names.intern("name-0")).toEqual({ index: 0, added: false });
      await expect(names.intern("x".repeat(1024))).rejects.toThrow("limit");
    } else {
      for (let i = 0; i < 128; i++) await references.add(i);
      expect(await references.has(0)).toBe(true);
      expect(await references.has(127)).toBe(true);
      await expect((async () => { for (let i = 128; i < 1024; i++) await references.add(i); })()).rejects.toThrow("limit");
    }
    expect(build).toHaveBeenCalled();
    for (const [, , options] of build.mock.calls) {
      expect(options).not.toHaveProperty("cacheBytes");
      expect(options).not.toHaveProperty("chunkBytes");
      expect(options).not.toHaveProperty("runEntries");
      expect(options?.maxStagingBytes).toBeLessThanOrEqual(16384);
    }
  } finally { build.mockRestore(); await names.close(); await references.close(); }
  expect(live.size).toBe(0);
});

it("admits the inherited bidi cache before staging and retires successful output", async () => {
  const fs = createMemoryFuseFileSystem(), storage = { fs, directory: "/" }, live = trackAnonymousFiles(fs);
  async function* input() { yield new TextEncoder().encode("אבג"); }
  await expect(streamBidiText(input(), storage, false, true, { maxWorkingBytes: defaultStorageCacheBytes - 1 }).next()).rejects.toThrow("limit");
  const chunks = [];
  for await (const chunk of streamBidiText(input(), storage, false, true)) chunks.push(new TextDecoder().decode(chunk));
  expect(chunks.join("")).toBe("\u202bגבא\u202c");
  expect(live.size).toBe(0);
});

it.each([false, true])("spills font widths through a caller's one-page cache and cleans up (abort=%s)", async abort => {
  const fs = createMemoryFuseFileSystem(), live = trackAnonymousFiles(fs), controller = new AbortController();
  const backing = new PagedStorage({ fs, cwd: "/", env: {}, signal: controller.signal }, 1);
  const { StoredFontWidths } = await import("./fonts/stored-widths.js");
  const widths = new StoredFontWidths(backing, { signal: controller.signal });
  try {
    for (let code = 0; code < 1500; code++) await widths.set(code, code + 100);
    expect(live.size).toBeGreaterThan(0);
    if (abort) {
      const reason = new Error("cancel font spill"); controller.abort(reason);
      await expect(widths.get(0)).rejects.toBe(reason);
    } else {
      for (const code of [0, 1499, 750, 1]) expect(await widths.get(code)).toBe(code + 100);
      expect(Reflect.get(backing, "maxPages")).toBe(1);
    }
  } finally { await backing.close(); }
  expect(live.size).toBe(0);
});
