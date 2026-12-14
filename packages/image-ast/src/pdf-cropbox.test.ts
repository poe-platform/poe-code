import { expect, it, onTestFinished } from "vitest";
import { PdfDocument, cosNumber, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage, PagedStorageCache } from "@poe-code/safe-fs/storage";
import { decodeImage, readImageMetadata } from "./codecs/index.js";
import { tryPdfDecode, tryPdfMetadata } from "./image-pdf.js";
import fixture from "./pdf-cropbox-fixture.json";
import sharp from "./index.js";

for (const rotation of [0, 90] as const) for (const userUnit of [1, 2]) {
  it(`selects CropBox pixels and metadata with rotation ${rotation}, UserUnit ${userUnit}`, async () => {
    const document = PdfDocument.create(), page = document.addPage([12, 8]);
    page.setCropBox(2, 1, 10, 7);
    page.setRotation(rotation);
    dictSet(page.pageDict, "UserUnit", cosNumber(userUnit));
    page.setRawContentStream("1 1 1 rg 0 0 12 8 re f 1 0 0 rg 2 1 3 2 re f 0 0 1 rg 8 5 2 2 re f");
    const bytes = document.save(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const signal = new AbortController().signal, storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 4);
    const source = { size: bytes.length, async read(at: number, length: number) { return bytes.subarray(at, at + length); } };
    try {
      for (const useCropBox of [false, true]) for (const densityY of [72, 144]) {
        const options = { useCropBox, density: 72, densityY };
        const [w, h] = useCropBox ? [8, 6] : [12, 8];
        const width = (rotation ? h! : w!) * userUnit, height = (rotation ? w! : h!) * userUnit * densityY / 72;
        const expected = { width, height };
        expect(readImageMetadata(bytes, options)).toMatchObject(expected);
        expect(await tryPdfMetadata(source, fs, "/", signal, options, storage)).toMatchObject(expected);
        const decoded = decodeImage(bytes, options);
        expect(decoded).toMatchObject(expected);
        const retained = await tryPdfDecode(source, storage, fs, "/", signal, options);
        expect(retained).toMatchObject(expected);
        expect(await storage.read(retained!.position, width * height * 4)).toEqual(decoded.data);
        if (useCropBox) {
          const at = rotation ? 0 : (height - 1) * width * 4;
          expect(Array.from(decoded.data.subarray(at, at + 4))).toEqual([255, 0, 0, 255]);
        }
      }
      await expect(tryPdfDecode(source, storage, fs, "/", signal, { useCropBox: true, limitInputPixels: 47 })).rejects.toThrow("pixel limit");
    } finally { await storage.close(); }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  });
}


it("matches recorded Poppler CropBox and MediaBox bounds and corner pixels", async () => {
  const bytes = new Uint8Array(Buffer.from(fixture.pdf, "base64")), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.pdf", bytes);
  for (const useCropBox of [false, true]) {
    const expected = fixture.expected[useCropBox ? "crop" : "media"];
    await sharp("/in.pdf", { filesystem: fs, useCropBox }).png().toFile("/out.png");
    for (const image of [decodeImage(bytes, { useCropBox }), decodeImage(await readFuseFile(fs, "/out.png"))]) {
      expect(image).toMatchObject({ width: expected.width, height: expected.height });
      for (const [x, y, rgba] of expected.pixels as [number, number, number[]][]) {
        const at = (y * image.width + x) * 4;
        expect(Array.from(image.data.subarray(at, at + 4))).toEqual(rgba);
      }
    }
  }
});

it.each(["pixels", "cancel"])("preserves existing output and cleans CropBox scratch after %s failure", async failure => {
  const document = PdfDocument.create(), page = document.addPage([120, 80]);
  page.setCropBox(10, 5, 110, 65);
  page.setRawContentStream("1 0 0 rg 10 5 100 60 re f");
  const input = document.save(), sentinel = new Uint8Array([7, 8, 9]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/out.png", sentinel);
  const controller = new AbortController(), reason = new Error("cancel PDF read");
  let cancelled = false;
  const filesystem = new Proxy(fs, { get(target, key) {
    if (key === "read" && failure === "cancel") return async (...args: Parameters<NonNullable<typeof fs.read>>) => {
      const result = await fs.read!(...args);
      cancelled = true; controller.abort(reason);
      return result;
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  await expect(sharp("/in.pdf", { filesystem, useCropBox: true, signal: controller.signal,
    ...(failure === "pixels" ? { limitInputPixels: 5999 } : {}) }).png().toFile("/out.png")).rejects.toThrow();
  if (failure === "cancel") expect(cancelled).toBe(true);
  expect(await readFuseFile(fs, "/out.png")).toEqual(sentinel);
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "out.png"]);
});

it.each([false, true])("uses a one-page pixel cache and cleans scratch with a backing quota: %s", async bounded => {
  const bytes = new Uint8Array(Buffer.from(fixture.pdf, "base64"));
  const fs = createMemoryFuseFileSystem(bounded ? { maxFileBytes: bytes.length + 128 } : {});
  onTestFinished(() => fs.destroy());
  const signal = new AbortController().signal, storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, undefined, new PagedStorageCache(1));
  try {
    const result = tryPdfDecode({ size: bytes.length, async read(at, length) { return bytes.subarray(at, at + length); } }, storage, fs, "/", signal, { useCropBox: true, limitInputPixels: 6000 });
    if (bounded) await expect(result).rejects.toThrow();
    else expect(await result).toMatchObject({ width: 100, height: 60 });
  } finally { await storage.close(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it.each([
  [2.25, 1.25, 11.9, 7.9],
  [-2, -1, 10, 7],
  [20, 20, 30, 30],
  [10, 7, 2, 1],
  [11.8, 7.8, 12, 8],
])("matches metadata to raster bounds for CropBox %j,%j,%j,%j", async (x0, y0, x1, y1) => {
  const document = PdfDocument.create(), page = document.addPage([12, 8]);
  page.setCropBox(x0, y0, x1, y1);
  page.setRotation(90);
  const bytes = document.save(), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const signal = new AbortController().signal, storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
  try {
    const options = { useCropBox: true, density: 100, densityY: 75 };
    const image = decodeImage(bytes, options), dimensions = { width: image.width, height: image.height };
    expect(readImageMetadata(bytes, options)).toMatchObject(dimensions);
    const source = { size: bytes.length, async read(at: number, length: number) { return bytes.subarray(at, at + length); } };
    expect(await tryPdfMetadata(source, fs, "/", signal, options, storage)).toMatchObject(dimensions);
    expect(await tryPdfDecode(source, storage, fs, "/", signal, options)).toMatchObject(dimensions);
  } finally { await storage.close(); }
});
