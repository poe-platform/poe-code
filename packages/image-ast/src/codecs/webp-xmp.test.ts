import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { PagedStorage } from "@poe-code/safe-fs/storage";
import type { RgbaImage } from "../ast.js";
import { decodeWebpImage, encodeWebpImage, readWebpMetadata } from "./webp.js";
import { decodeWebpToStorage, readWebpMetadataFromSource } from "./webp-input-storage.js";
import { encodeWebpFromStorage } from "./webp-storage.js";

for (const animated of [false, true]) for (const lossless of [false, true]) {
  it(`preserves XMP through buffered and paged WebP codecs (animated=${animated}, lossless=${lossless})`, async () => {
    const signal = new AbortController().signal;
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const storage = new PagedStorage({ fs: fixtureFs1, cwd: "/", env: {}, signal }, 1);
    try {
      for (const length of [undefined, 0, 32, 8193]) {
        const xmp = length === undefined ? undefined : Uint8Array.from({ length }, (_, i) => i % 251);
        const image: RgbaImage = { width: 2, height: animated ? 2 : 1, data: new Uint8Array(animated ? 16 : 8).fill(255), format: "webp", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false, ...(xmp === undefined ? {} : { xmp }) };
        const options = { lossless, ...(animated ? { pageHeight: 1 } : {}) };
        const bytes = encodeWebpImage(image, options);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        expect(view.getUint32(4, true)).toBe(bytes.length - 8);
        const chunks = new Map<string, Uint8Array>();
        let at = 12;
        while (at < bytes.length) {
          const size = view.getUint32(at + 4, true);
          chunks.set(new TextDecoder().decode(bytes.subarray(at, at + 4)), bytes.slice(at + 8, at + 8 + size));
          if (size & 1) expect(bytes[at + 8 + size]).toBe(0);
          at += 8 + size + (size & 1);
        }
        expect(at).toBe(bytes.length);
        expect(chunks.get("XMP ")).toEqual(xmp);
        expect((chunks.get("VP8X")?.[0] ?? 0) & 4).toBe(xmp === undefined ? 0 : 4);
        const position = await storage.allocate(image.data.length);
        await storage.write(position, image.data);
        const parts: Uint8Array[] = [];
        for await (const part of encodeWebpFromStorage({ ...image, position }, storage, signal, options)) parts.push(part);
        expect(new Uint8Array(Buffer.concat(parts))).toEqual(bytes);
        const borrowed = new Uint8Array(4096);
        const source = { size: bytes.length, async read(at: number, size: number) {
          expect(size).toBeLessThanOrEqual(4096);
          borrowed.fill(0); borrowed.set(bytes.subarray(at, at + size)); return borrowed.subarray(0, size);
        } };
        const metadata = await readWebpMetadataFromSource(source, signal);
        expect(metadata.xmp).toEqual(xmp);
        expect(readWebpMetadata(bytes).xmp).toEqual(xmp);
        for (let page = 0; page < (animated ? 2 : 1); page++) {
          expect(decodeWebpImage(bytes, { page }).xmp).toEqual(xmp);
          expect((await decodeWebpToStorage(source, storage, signal, { page })).xmp).toEqual(xmp);
          expect((await decodeWebpToStorage(source, storage, signal, { page }, metadata)).xmp).toEqual(xmp);
        }
        bytes.fill(0); borrowed.fill(0);
        expect(metadata.xmp).toEqual(xmp);
      }
    } finally { await storage.close(); }
  });
}

it("does not read an XMP chunk extending beyond the input", async () => {
  const bytes = encodeWebpImage({ width: 1, height: 1, data: new Uint8Array(4).fill(255), format: "webp", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false, xmp: new Uint8Array(3) });
  // XMP is the final chunk: eight header bytes, three data bytes and one pad byte.
  new DataView(bytes.buffer).setUint32(bytes.length - 8, bytes.length, true);
  const source = { size: bytes.length, async read(at: number, length: number) {
    expect(at + length).toBeLessThanOrEqual(bytes.length);
    return bytes.subarray(at, at + length);
  } };
  expect(readWebpMetadata(bytes).xmp).toBeUndefined();
  expect((await readWebpMetadataFromSource(source, new AbortController().signal)).xmp).toBeUndefined();
});
