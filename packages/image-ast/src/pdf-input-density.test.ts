import { expect, it, onTestFinished } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodeImage, readImageMetadata } from "./codecs/index.js";
import { tryPdfDecode, tryPdfMetadata } from "./image-pdf.js";

it.each([0, 90] as const)("keeps PDF metadata, pixels and resolution aligned at rotation %i", async rotation => {
  const document = PdfDocument.create(), page = document.addPage([12, 8]);
  page.setRotation(rotation);
  page.setRawContentStream("1 0 0 rg 0 0 12 8 re f");
  const bytes = document.save(), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const signal = new AbortController().signal, storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
  const source = { size: bytes.length, async read(at: number, length: number) { return bytes.subarray(at, at + length); } };
  const options = { density: 144, densityY: 72 };
  const expected = { width: rotation === 0 ? 24 : 16, height: rotation === 0 ? 8 : 12,
    density: 144, resolution: { x: 144, y: 72, unit: "inch" } };
  try {
    expect(readImageMetadata(bytes, options)).toMatchObject(expected);
    expect(decodeImage(bytes, options)).toMatchObject(expected);
    expect(await tryPdfMetadata(source, fs, "/", signal, options, storage)).toMatchObject(expected);
    const image = await tryPdfDecode(source, storage, fs, "/", signal, options);
    expect(image).toMatchObject(expected);
    expect(Array.from(await storage.read(image!.position, 4))).toEqual([255, 0, 0, 255]);
    // A taller Y density must be admitted against its actual output pixel count.
    await expect(tryPdfDecode(source, storage, fs, "/", signal,
      { density: 72, densityY: 144, limitInputPixels: 100 })).rejects.toThrow("Input image exceeds pixel limit");
  } finally { await storage.close(); }
});
