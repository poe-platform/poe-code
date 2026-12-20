import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, vi } from "vitest";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfFileSource } from "../source.js";
import { encodeJpeg } from "../render/raster.js";
import { decodeJpegToRgba } from "./images.js";
import { PdfRetainedJpeg } from "./retained-jpeg.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));

it("reads each immutable strip block once across adjacent output rows", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input", fixture("jpeg-gray-strip.jpg"));
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 64 });
  const storage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
  const read = vi.spyOn(storage, "read"), write = vi.spyOn(storage, "write");
  let image: PdfRetainedJpeg | undefined;
  try {
    image = await PdfRetainedJpeg.open(source, { coefficientStorage: storage, preserveSamples: true });
    expect(read).toHaveBeenCalledTimes(8);
    expect(write).toHaveBeenCalledTimes(9);
    read.mockClear(); write.mockClear();
    const rows = [];
    for await (const row of image.rows()) rows.push(row);
    // 32x8 baseline grayscale, recorded independently with Pillow.
    expect(Buffer.concat(rows)).toEqual(Buffer.from(fixture("jpeg-gray-strip.gray")));
    expect(write).not.toHaveBeenCalled();
    expect(read.mock.calls.map(([position, length]) => [position, length])).toEqual([
      [8, 128], [136, 128], [264, 128], [392, 128],
    ]);
  } finally {
    image?.close(); await source.close(); await storage.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }
});

it("rolls sample block rows over without retaining the image or borrowing backing bytes", async () => {
  const width = 25, height = 33, data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i++) data[i] = i * 31 % 256;
  const bytes = encodeJpeg({ width, height, data }), expected = decodeJpegToRgba(bytes);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
  const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 64 });
  const storage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
  // Reuse one backend result to expose accidental retention of borrowed bytes.
  const borrowed = new Uint8Array(128), actualRead = storage.read.bind(storage);
  const read = vi.spyOn(storage, "read").mockImplementation(async (...args) => {
    borrowed.set(await actualRead(...args)); return borrowed;
  });
  let image: PdfRetainedJpeg | undefined;
  try {
    image = await PdfRetainedJpeg.open(source, { coefficientStorage: storage });
    read.mockClear();
    const rows = [];
    for await (const row of image.rows()) rows.push(row);
    expect(Buffer.concat(rows)).toEqual(Buffer.from(expected.data));
    const addresses = read.mock.calls.map(([position]) => position);
    expect(addresses.length).toBeGreaterThan(4);
    expect(addresses.length).toBe(new Set(addresses).size);
    read.mockClear();
    expect((await image.rows().next()).value).toEqual(rows[0]);
    expect(read).toHaveBeenCalled();
  } finally {
    image?.close(); await source.close(); await storage.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    await fs.destroy();
  }
});

it.each(["owner", "working limit", "read", "short read", "cached cancel"])(
  "preserves sample-cache admission and cleanup on %s failure", async mode => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", fixture("jpeg-gray-strip.jpg"));
    const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 64 });
    const storage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2);
    const controller = new AbortController(), failure = new Error("sample failure"), budget = new PdfMemoryBudget();
    let image: PdfRetainedJpeg | undefined;
    try {
      const allocations: number[] = [];
      const measured = await PdfRetainedJpeg.open(source, {
        coefficientStorage: storage, onDecoderAllocation(bytes) { allocations.push(bytes); },
      });
      const base = measured.decoderBytes;
      expect(allocations.reduce((total, bytes) => total + bytes, 0)).toBe(base);
      measured.close();
      let calls = 0;
      const opening = PdfRetainedJpeg.open(source, {
        coefficientStorage: storage, signal: controller.signal,
        maxWorkingBytes: mode === "working limit" ? base - 1 : base + 32 * 12,
        onDecoderAllocation(bytes) {
          if (++calls === allocations.length && mode === "owner") throw failure;
          budget.reserve(bytes);
        },
      });
      if (mode === "owner" || mode === "working limit") {
        if (mode === "owner") await expect(opening).rejects.toBe(failure);
        else await expect(opening).rejects.toThrow("limit");
      } else {
        image = await opening;
        expect(budget.liveBytes).toBe(base);
        const read = vi.spyOn(storage, "read");
        if (mode === "read") read.mockRejectedValueOnce(failure);
        if (mode === "short read") read.mockResolvedValueOnce(new Uint8Array(127));
        const rows = image.rows();
        if (mode === "cached cancel") {
          await rows.next(); expect(read).toHaveBeenCalledTimes(4);
          controller.abort(failure);
        }
        if (mode === "short read") await expect(rows.next()).rejects.toThrow("Incomplete JPEG coefficient read");
        else await expect(rows.next()).rejects.toBe(failure);
        if (mode === "cached cancel") expect(read).toHaveBeenCalledTimes(4);
        expect(budget.liveBytes).toBe(base);
      }
    } finally {
      image?.close(); await source.close(); await storage.close(); budget.close();
      expect(budget.liveBytes).toBe(0);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      await fs.destroy();
    }
  },
);
