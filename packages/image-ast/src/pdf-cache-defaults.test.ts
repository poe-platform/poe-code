import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes, PagedStorage, PagedStorageCache } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PdfFileSource, PdfRetainedReader } from "@poe-code/pdf-ast/image";
import { tryPdfDecode, tryPdfMetadata } from "./image-pdf.js";
import { decodeImage } from "./codecs/index.js";

it("inherits PDF source and value cache capacities independently of caller read windows", async () => {
  const document = PdfDocument.create();
  document.addPage([17, 11]);
  const bytes = document.save(), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const signal = new AbortController().signal;
  const fromStream = vi.spyOn(PdfFileSource, "fromStream");
  const open = vi.spyOn(PdfRetainedReader, "open");
  onTestFinished(() => { fromStream.mockRestore(); open.mockRestore(); });
  const read = vi.fn(async (position: number, length: number) => {
    expect(length).toBeLessThanOrEqual(16384);
    return bytes.subarray(position, position + length);
  });
  expect(await tryPdfMetadata({ size: bytes.length, read }, fs, "/", signal, {}))
    .toMatchObject({ width: 17, height: 11 });
  const source = await fromStream.mock.results[0]!.value as PdfFileSource;
  const values = open.mock.calls[0]![2]!.valueArrays!.arrayStorage as PagedStorage;
  expect(Reflect.get(source, "cachePages") * source.chunkBytes).toBe(defaultStorageCacheBytes);
  expect(Reflect.get(values, "maxPages") * Reflect.get(values, "pageBytes")).toBe(defaultStorageCacheBytes);
  expect(fromStream.mock.calls[0]![3]).toEqual({ signal });
  expect(open.mock.calls[0]![2]).not.toHaveProperty("chunkBytes");
  expect(Reflect.get(source, "cache").size).toBe(0);
  expect(Reflect.get(values, "pages").size).toBe(0);
});

it.each(["success", "cancel", "write"])("preserves a caller's one-page shared cache and cleans PDF spills on %s", async phase => {
  const document = PdfDocument.create();
  document.addPage([80, 80]).setRawContentStream("0.2 0.7 0.4 rg 2 3 73 71 re f");
  const bytes = document.save(), expected = decodeImage(bytes), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const controller = new AbortController(), signal = controller.signal;
  const cache = new PagedStorageCache(1);
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, undefined, cache);
  const create = vi.spyOn(fs, "createAnonymous"), release = vi.spyOn(fs, "release");
  const write = fs.write!.bind(fs), failure = new Error("PDF spill failed");
  vi.spyOn(fs, "write").mockImplementation(async (...args) => {
    // The source and indexes stage first; fail only the caller's pixel spill.
    if (Reflect.get(storage, "descriptor")) {
      if (phase === "cancel") controller.abort(failure);
      if (phase !== "success") throw failure;
    }
    return write(...args);
  });
  const source = { size: bytes.length, async read(at: number, length: number) {
    expect(length).toBeLessThanOrEqual(16384);
    return bytes.subarray(at, at + length);
  } };
  try {
    const result = tryPdfDecode(source, storage, fs, "/", signal);
    if (phase === "success") {
      const image = (await result)!;
      expect(Reflect.get(storage, "descriptor")).toBeDefined();
      expect(cache.residentBytes).toBe(cache.pageBytes);
      const actual = new Uint8Array(image.width * image.height * 4);
      for (let offset = 0; offset < actual.length; offset += 4096) {
        actual.set(await storage.read(image.position + offset, Math.min(4096, actual.length - offset)), offset);
      }
      expect(actual).toEqual(expected.data);
      expect(cache.residentBytes).toBe(cache.pageBytes);
    } else await expect(result).rejects.toBe(failure);
  } finally { await storage.close(); }
  expect(cache.residentBytes).toBe(0);
  expect(create).toHaveBeenCalled();
  expect(release).toHaveBeenCalledTimes(create.mock.calls.length);
});
