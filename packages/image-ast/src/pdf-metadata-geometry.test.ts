import { expect, it, onTestFinished, vi } from "vitest";
import { PdfDocument, PdfRetainedPage, cosNumber, dictDelete, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { readImageMetadata } from "./codecs/index.js";
import { tryPdfDecode, tryPdfMetadata } from "./image-pdf.js";

for (const density of [72, 144]) for (const userUnit of [1, 2])
for (const rotation of [0, 90, 180, 270] as const) {
  it(`matches PDF metadata to decoded pixels: ${density} DPI, UserUnit ${userUnit}, rotation ${rotation}`, async () => {
    const document = PdfDocument.create(), page = document.addPage([10, 6]);
    page.setRotation(rotation);
    dictSet(page.pageDict, "UserUnit", cosNumber(userUnit));
    page.setRawContentStream("1 0 0 rg 1 1 3 2 re f");
    const bytes = document.save(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const signal = new AbortController().signal, storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    const source = { size: bytes.length, async read(at: number, length: number) { return bytes.subarray(at, at + length); } };
    const dimensions = rotation === 90 || rotation === 270 ? [6, 10] : [10, 6];
    const expected = { width: dimensions[0]! * userUnit * density / 72, height: dimensions[1]! * userUnit * density / 72 };
    try {
      expect(readImageMetadata(bytes, { density })).toMatchObject(expected);
      expect(await tryPdfMetadata(source, fs, "/", signal, { density }, storage)).toMatchObject(expected);
      expect(await tryPdfDecode(source, storage, fs, "/", signal, { density })).toMatchObject(expected);
    } finally { await storage.close(); }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  });
}

it("inspects huge inherited rotated pages without evaluating content or allocating pixels", async () => {
  const document = PdfDocument.create(), page = document.addPage([100000, 60000]);
  const parent = document.cos.resolve(dictGet(page.pageDict, "Parent"));
  if (parent?.kind !== "dict") throw new Error("Missing page parent");
  dictDelete(page.pageDict, "Rotate");
  dictSet(parent, "Rotate", cosNumber(270));
  dictSet(page.pageDict, "UserUnit", cosNumber(2));
  page.setRawContentStream("1 0 0 rg 0 0 100000 60000 re f");
  const bytes = document.save(), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/scratch");
  const signal = new AbortController().signal, storage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal });
  const allocate = vi.spyOn(storage, "allocate"), evaluate = vi.spyOn(PdfRetainedPage.prototype, "evaluateSteps").mockImplementation(() => { throw new Error("Metadata must not evaluate page content"); });
  try {
    const metadata = await tryPdfMetadata({ size: bytes.length, async read(at, length) {
      expect(length).toBeLessThanOrEqual(16384);
      return bytes.subarray(at, at + length);
    } }, fs, "/scratch", signal, { density: 144 }, storage);
    expect(metadata).toMatchObject({ width: 240000, height: 400000 });
    expect(evaluate).not.toHaveBeenCalled();
    expect(allocate.mock.calls.every(([length]) => length <= 65536)).toBe(true);
  } finally { evaluate.mockRestore(); allocate.mockRestore(); await storage.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each(["metadata", "decode"])("applies input pixel limits after UserUnit scaling during %s", async mode => {
  const document = PdfDocument.create(), page = document.addPage([100, 60]);
  page.setRotation(90);
  dictSet(page.pageDict, "UserUnit", cosNumber(2));
  const bytes = document.save(), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const signal = new AbortController().signal, storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
  const source = { size: bytes.length, async read(at: number, length: number) { return bytes.subarray(at, at + length); } };
  const options = { limitInputPixels: 6000 };
  try {
    await expect(mode === "metadata" ? tryPdfMetadata(source, fs, "/", signal, options, storage)
      : tryPdfDecode(source, storage, fs, "/", signal, options)).rejects.toThrow("Input image exceeds pixel limit (120x200 > 6000)");
  } finally { await storage.close(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
