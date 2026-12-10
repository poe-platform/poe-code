import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import {PagedStorage} from "@poe-code/safe-fs/storage";
import {decodeTiffImage} from "./codecs/netpbm.js";
import {decodeTiffToStorage} from "./codecs/tiff-input-storage.js";

function fixture(photometric: number, samples?: number, truncated = false): Uint8Array {
  const bytes = new Uint8Array(6000), view = new DataView(bytes.buffer);
  bytes.set([73, 73, 42, 0]);
  let end = 8, next = 4;
  for (const value of [0, 127, 255]) {
    const pixels = end;
    const length = 2 * (samples ?? 1) - Number(truncated);
    bytes.fill(value, pixels, pixels + length);
    end += length;
    const palette = end;
    if (photometric === 3) {
      for (let channel = 0; channel < 3; channel++) {
        for (let i = 0; i < 256; i++) view.setUint16(end + 2 * (channel * 256 + i), channel === 1 ? i * 257 : 0, true);
      }
      end += 1536;
    }
    const entries = [[256, 4, 1, 2], [257, 4, 1, 1], [258, 3, 1, 8], [259, 3, 1, 1],
      [262, 3, 1, photometric], [273, 4, 1, pixels], [278, 4, 1, 1], [279, 4, 1, length]];
    if (samples !== undefined) entries.push([277, 3, 1, samples]);
    if (photometric === 3) entries.push([320, 3, 768, palette]);
    entries.sort((a, b) => a[0]! - b[0]!);
    view.setUint32(next, end, true);
    view.setUint16(end, entries.length, true);
    entries.forEach(([tag, type, count, value], i) => {
      const at = end + 2 + i * 12;
      view.setUint16(at, tag!, true);
      view.setUint16(at + 2, type!, true);
      view.setUint32(at + 4, count!, true);
      view.setUint32(at + 8, value!, true);
    });
    next = end + 2 + entries.length * 12;
    end = next + 4;
  }
  return bytes.slice(0, end);
}

for (const retained of [false, true]) {
  for (const photometric of [1, 3]) {
    it(`defaults omitted SamplesPerPixel to one for photometric=${photometric}, retained=${retained}`, async () => {
      const bytes = fixture(photometric);
      const signal = new AbortController().signal;
      const fixtureFs1 = createMemoryFuseFileSystem();
      onTestFinished(() => fixtureFs1.destroy());
      const storage = new PagedStorage({fs: fixtureFs1, cwd: "/", env: {}, signal});
      try {
        for (const [page, value] of [0, 127, 255].entries()) {
          const source = {size: bytes.length, async read(at: number, length: number) {return bytes.subarray(at, at + length);}};
          const image = retained ? await decodeTiffToStorage(source, storage, signal, {page}) : decodeTiffImage(bytes, page);
          expect(image).toMatchObject({width: 2, height: 1, pages: 3, hasAlpha: false});
          const data = "position" in image ? await storage.read(image.position, 8) : image.data;
          const pixel = photometric === 3 ? [0, value, 0, 255] : [value, value, value, 255];
          expect(Array.from(data)).toEqual([...pixel, ...pixel]);
        }
      } finally {await storage.close();}
    });
  }
  it.each([undefined, 3, 4])(`preserves strip validation and explicit samples=%s, retained=${retained}`, async samples => {
    const signal = new AbortController().signal;
    const fixtureFs2 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs2.destroy());
    const storage = new PagedStorage({fs: fixtureFs2, cwd: "/", env: {}, signal});
    try {
      for (const truncated of [false, true]) {
        const bytes = fixture(samples === undefined ? 1 : 2, samples, truncated);
        const decode = async () => retained
          ? decodeTiffToStorage({size: bytes.length, async read(at, length) {return bytes.subarray(at, at + length);}}, storage, signal, {page: 1})
          : decodeTiffImage(bytes, 1);
        if (truncated) await expect(decode()).rejects.toThrow("Truncated TIFF strip pixels");
        else {
          const image = await decode();
          expect(image).toMatchObject({channels: samples ?? 1, hasAlpha: samples === 4});
          const data = "position" in image ? await storage.read(image.position, 8) : image.data;
          const alpha = samples === 4 ? 127 : 255;
          expect(Array.from(data)).toEqual([127, 127, 127, alpha, 127, 127, 127, alpha]);
        }
      }
    } finally {await storage.close();}
  });
}

for (const retained of [false, true]) {
  it(`scales 8-bit palette alpha independently of ColorMap precision, retained=${retained}`, async () => {
    const bytes = fixture(3, 2), signal = new AbortController().signal;
    const fixtureFs3 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs3.destroy());
    const storage = new PagedStorage({fs: fixtureFs3, cwd: "/", env: {}, signal});
    try {
      const image = retained ? await decodeTiffToStorage({size: bytes.length, async read(at, count) {return bytes.subarray(at, at + count);}}, storage, signal, {page: 1}) : decodeTiffImage(bytes, 1);
      const data = "position" in image ? await storage.read(image.storedData16!.position, 16) : new Uint8Array(image.data16!.buffer);
      expect(Array.from(new Uint16Array(data.buffer, data.byteOffset, 8))).toEqual([0, 32639, 0, 32639, 0, 32639, 0, 32639]);
    } finally {await storage.close();}
  });
}
