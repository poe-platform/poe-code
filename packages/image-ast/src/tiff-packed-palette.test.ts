import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {deflateSync} from "node:zlib";
import { onTestFinished, expect, it, vi } from "vitest";

import {PagedStorage} from "@poe-code/safe-fs/storage";
import {encodeTiffFromStorage} from "./codecs/tiff-storage.js";
import {decodeTiffImage, encodeTiffImage} from "./codecs/netpbm.js";
import {decodeTiffToStorage} from "./codecs/tiff-input-storage.js";

function fixture(bits: number, little: boolean, fillOrder: number, compression: number, tiled: boolean, width = tiled ? 19 : 11, photometric = 3) {
  const height = 3, colors = 2 ** bits;
  const chunkWidth = tiled ? 16 : width, chunkHeight = tiled ? 16 : 2;
  const stride = Math.ceil(chunkWidth * bits / 8);
  const indexAt = (x: number, y: number) => (x + y * 3) % colors;
  const rgb = (index: number) => photometric === 3 ? [index * 17, 255 - index * 13, 32 + index * 7]
    : Array(3).fill((photometric === 0 ? colors - 1 - index : index) * 255 / (colors - 1));
  const chunks = [0, 1].map(chunk => {
    const rows = tiled ? chunkHeight : Math.min(chunkHeight, height - chunk * chunkHeight);
    const packed = new Uint8Array(stride * rows);
    for (let y = 0; y < rows; y++) for (let x = 0; x < chunkWidth; x++) {
      const index = indexAt(x + (tiled ? chunk * chunkWidth : 0), y + (tiled ? 0 : chunk * chunkHeight));
      packed[y * stride + Math.floor(x * bits / 8)]! |= index << (8 - bits - x * bits % 8);
    }
    let encoded = packed;
    if (compression === 8) encoded = new Uint8Array(deflateSync(packed));
    if (compression === 32773) encoded = Uint8Array.from(Array.from(packed).flatMap(byte => [0, byte]));
    if (compression === 5) {
      const codes = [256, ...packed, 257]; // Small literal-only LZW stream, before the first width change.
      encoded = new Uint8Array(Math.ceil(codes.length * 9 / 8));
      codes.forEach((code, i) => {
        for (let bit = 0; bit < 9; bit++) encoded[Math.floor((i * 9 + bit) / 8)]! |= ((code >>> (8 - bit)) & 1) << (7 - (i * 9 + bit) % 8);
      });
    }
    if (fillOrder === 2) encoded = encoded.map(byte => {
      let reversed = 0;
      for (let bit = 0; bit < 8; bit++) reversed = (reversed << 1) | ((byte >>> bit) & 1);
      return reversed;
    });
    return encoded;
  });
  const tags = [[256, 4, [width]], [257, 4, [height]], [258, 3, [bits]], [259, 3, [compression]],
    [262, 3, [photometric]], [266, 3, [fillOrder]], [277, 3, [1]],
    [tiled ? 322 : 278, 4, [tiled ? chunkWidth : chunkHeight]],
    [tiled ? 324 : 273, 4, [0, 0]], [tiled ? 325 : 279, 4, chunks.map(chunk => chunk.length)],
    [320, 3, [0, 1, 2].flatMap(channel => Array.from({length: colors}, (_, index) => rgb(index)[channel]! * 257))]] as [number, number, number[]][];
  if (tiled) tags.push([323, 4, [chunkHeight]]);
  tags.sort((a, b) => a[0] - b[0]);
  const bytes = new Uint8Array(512 + colors * 6 + chunks.reduce((sum, chunk) => sum + chunk.length, 0)), view = new DataView(bytes.buffer);
  bytes.set(little ? [73, 73] : [77, 77]);
  view.setUint16(2, 42, little);view.setUint32(4, 8, little);view.setUint16(8, tags.length, little);
  let end = 8 + 2 + tags.length * 12 + 4;
  let offsetsAt = 0, paletteCountAt = 0, countsAt = 0;
  tags.forEach(([tag, type, values], i) => {
    const at = 10 + i * 12, size = type === 3 ? 2 : 4;
    view.setUint16(at, tag, little);view.setUint16(at + 2, type, little);view.setUint32(at + 4, values.length, little);
    const data = values.length * size > 4 ? end : at + 8;
    if (data === end) {view.setUint32(at + 8, end, little);end += values.length * size;}
    values.forEach((value, j) => type === 3 ? view.setUint16(data + j * size, value, little) : view.setUint32(data + j * size, value, little));
    if (tag === 273 || tag === 324) offsetsAt = data;
    if (tag === 279 || tag === 325) countsAt = data;
    if (tag === 320) paletteCountAt = at + 4;
  });
  chunks.forEach((chunk, i) => {view.setUint32(offsetsAt + i * 4, end, little);bytes.set(chunk, end);end += chunk.length;});
  const expected = Array.from({length: width * height}, (_, i) => [...rgb(indexAt(i % width, Math.floor(i / width))), 255]).flat();
  return {bytes: bytes.slice(0, end), expected, width, height, paletteCountAt, countsAt};
}

for (const retained of [false, true]) {
  for (const bits of [1, 2, 4]) for (const little of [true, false]) for (const fillOrder of [1, 2]) for (const compression of [1, 5, 8, 32773]) for (const tiled of [false, true]) {
    it(`decodes packed palette bits=${bits} LE=${little} fill=${fillOrder} compression=${compression} tiled=${tiled} retained=${retained}`, async () => {
      const {bytes, expected, width, height} = fixture(bits, little, fillOrder, compression, tiled);
      const signal = new AbortController().signal;
      const fixtureFs1 = createMemoryFuseFileSystem();
      onTestFinished(() => fixtureFs1.destroy());
      const storage = new PagedStorage({fs: fixtureFs1, cwd: "/", env: {}, signal});
      try {
        const image = retained ? await decodeTiffToStorage({size: bytes.length, async read(at, count) {return bytes.subarray(at, at + count);}}, storage, signal) : decodeTiffImage(bytes);
        expect(image).toMatchObject({width, height, channels: 3, hasAlpha: false, bitsPerSample: bits});
        expect(Array.from("position" in image ? await storage.read(image.position, expected.length) : image.data)).toEqual(expected);
      } finally {await storage.close();}
    });
  }
  for (const bits of [1, 2, 4]) for (const compression of [1, 8]) {
    it(`keeps packed row position across chunks, bits=${bits} compression=${compression} retained=${retained}`, async () => {
      const {bytes, expected} = fixture(bits, true, 2, compression, false, 8201);
      const signal = new AbortController().signal;
      const fixtureFs2 = createMemoryFuseFileSystem();
      onTestFinished(() => fixtureFs2.destroy());
      const storage = new PagedStorage({fs: fixtureFs2, cwd: "/", env: {}, signal});
      try {
        const image = retained ? await decodeTiffToStorage({size: bytes.length, async read(at, count) {return bytes.subarray(at, at + count);}}, storage, signal) : decodeTiffImage(bytes);
        for (let at = 0; at < expected.length; at += 4096) {
          const length = Math.min(4096, expected.length - at);
          const data = "position" in image ? await storage.read(image.position + at, length) : image.data.subarray(at, at + length);
          expect(Array.from(data)).toEqual(expected.slice(at, at + length));
        }
      } finally {await storage.close();}
    });
  }
  for (const bits of [1, 2, 4]) for (const malformed of ["palette", "strip", "tile"] as const) {
    it(`rejects malformed packed ${bits}-bit ${malformed}, retained=${retained}`, async () => {
      const {bytes, paletteCountAt, countsAt} = fixture(bits, true, 1, 1, malformed === "tile");
      const view = new DataView(bytes.buffer);
      const at = malformed === "palette" ? paletteCountAt : countsAt;
      view.setUint32(at, view.getUint32(at, true) - 1, true);
      const signal = new AbortController().signal;
      const fixtureFs3 = createMemoryFuseFileSystem();
      onTestFinished(() => fixtureFs3.destroy());
      const storage = new PagedStorage({fs: fixtureFs3, cwd: "/", env: {}, signal});
      try {
        await expect((async () => retained ? decodeTiffToStorage({size: bytes.length, async read(at, count) {return bytes.subarray(at, at + count);}}, storage, signal) : decodeTiffImage(bytes))()).rejects.toThrow(malformed === "palette" ? "TIFF ColorMap" : "Truncated TIFF");
      } finally {await storage.close();}
    });
  }
}

for (const retained of [false, true]) {
  for (const bits of [1, 2, 4]) for (const photometric of [0, 1]) for (const fillOrder of [1, 2]) for (const compression of [1, 5, 8, 32773]) {
    it(`decodes packed gray bits=${bits} photo=${photometric} fill=${fillOrder} compression=${compression} retained=${retained}`, async () => {
      const {bytes, expected, width, height} = fixture(bits, true, fillOrder, compression, false, 11, photometric);
      const signal = new AbortController().signal;
      const fixtureFs4 = createMemoryFuseFileSystem();
      onTestFinished(() => fixtureFs4.destroy());
      const storage = new PagedStorage({fs: fixtureFs4, cwd: "/", env: {}, signal});
      try {
        const image = retained ? await decodeTiffToStorage({size: bytes.length, async read(at, count) {return bytes.subarray(at, at + count);}}, storage, signal) : decodeTiffImage(bytes);
        expect(image).toMatchObject({width, height, channels: 1, bitsPerSample: bits});
        expect(Array.from("position" in image ? await storage.read(image.position, expected.length) : image.data)).toEqual(expected);
      } finally {await storage.close();}
    });
  }
  for (const bits of [1, 2, 4]) for (const compression of [1, 8]) for (const truncated of [false, true]) {
    it(`handles gray chunk boundaries and truncation bits=${bits} compression=${compression} truncated=${truncated} retained=${retained}`, async () => {
      const {bytes, expected, countsAt} = fixture(bits, true, 2, compression, false, 8201, 1);
      if (truncated) {
        const view = new DataView(bytes.buffer);
        view.setUint32(countsAt, view.getUint32(countsAt, true) - 1, true);
      }
      const signal = new AbortController().signal;
      const fixtureFs5 = createMemoryFuseFileSystem();
      onTestFinished(() => fixtureFs5.destroy());
      const storage = new PagedStorage({fs: fixtureFs5, cwd: "/", env: {}, signal});
      try {
        const decode = async () => retained ? decodeTiffToStorage({size: bytes.length, async read(at, count) {return bytes.subarray(at, at + count);}}, storage, signal) : decodeTiffImage(bytes);
        if (truncated) await expect(decode()).rejects.toThrow();
        else {
          const image = await decode();
          for (let at = 0; at < expected.length; at += 4096) {
            const length = Math.min(4096, expected.length - at);
            const data = "position" in image ? await storage.read(image.position + at, length) : image.data.subarray(at, at + length);
            expect(Array.from(data)).toEqual(expected.slice(at, at + length));
          }
        }
      } finally {await storage.close();}
    });
  }
  for (const compression of [5, 8, 32773]) {
    it(`rejects truncated compressed bilevel strips compression=${compression} retained=${retained}`, async () => {
      const {bytes, countsAt} = fixture(1, true, 1, compression, false, 11, 0);
      new DataView(bytes.buffer).setUint32(countsAt, 1, true);
      const signal = new AbortController().signal;
      const fixtureFs6 = createMemoryFuseFileSystem();
      onTestFinished(() => fixtureFs6.destroy());
      const storage = new PagedStorage({fs: fixtureFs6, cwd: "/", env: {}, signal});
      try {
        await expect((async () => retained ? decodeTiffToStorage({size: bytes.length, async read(at, count) {return bytes.subarray(at, at + count);}}, storage, signal) : decodeTiffImage(bytes))()).rejects.toThrow();
      } finally {await storage.close();}
    });
  }
  it(`decodes Pillow hopper2I with RowsPerStrip exceeding height, retained=${retained}`, async () => {
    // Pillow 9990410f002fe8e8667511e53f7454d71cb8fbda, Tests/images/tiff_gray_2_4_bpp/hopper2I.tif.
    const bytes = readFileSync(new URL("./fixtures/tiff/hopper2I.tif", import.meta.url));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe("4e63ca72b613a259e6c25db60ebcd78fec1999b140e5ae026f2f1daf2f16b198");
    const signal = new AbortController().signal;
    const fixtureFs7 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs7.destroy());
    const storage = new PagedStorage({fs: fixtureFs7, cwd: "/", env: {}, signal});
    try {
      const image = retained ? await decodeTiffToStorage({size: bytes.length, async read(at, count) {return bytes.subarray(at, at + count);}}, storage, signal) : decodeTiffImage(bytes);
      expect(image).toMatchObject({width: 128, height: 128, bitsPerSample: 2, channels: 1});
      const expected = Array.from(bytes.subarray(8, 4104)).flatMap(byte => [6, 4, 2, 0].flatMap(shift => {
        const gray = 255 - ((byte >>> shift) & 3) * 85;
        return [gray, gray, gray, 255];
      }));
      for (let at = 0; at < expected.length; at += 4096) {
        const length = Math.min(4096, expected.length - at);
        const data = "position" in image ? await storage.read(image.position + at, length) : image.data.subarray(at, at + length);
        expect(Array.from(data)).toEqual(expected.slice(at, at + length));
      }
    } finally {await storage.close();}
  });
}

for (const bits of [1, 2, 4, 8]) for (const little of [false, true]) {
  it(`preserves ColorMap precision independently of ${bits}-bit indices, LE=${little}`, async () => {
    const {bytes, paletteCountAt, width, height} = fixture(bits, little, 1, 1, false);
    const view = new DataView(bytes.buffer), colors = 2 ** bits;
    const paletteAt = view.getUint32(paletteCountAt + 4, little);
    const color = (index: number, channel: number) => (64923 + index * 224 + channel * 137) % 65536;
    for (let channel = 0; channel < 3; channel++) for (let index = 0; index < colors; index++) {
      view.setUint16(paletteAt + (channel * colors + index) * 2, color(index, channel), little);
    }
    const expected = Array.from({length: width * height}, (_, i) => {
      const index = (i % width + Math.floor(i / width) * 3) % colors;
      return [color(index, 0), color(index, 1), color(index, 2), 65535];
    }).flat();
    const signal = new AbortController().signal, fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({fs: fs, cwd: "/", env: {}, signal});
    try {
      const buffered = decodeTiffImage(bytes);
      const retained = await decodeTiffToStorage({size: bytes.length, async read(at, count) {return bytes.subarray(at, at + count);}}, storage, signal);
      for (const image of [buffered, retained]) expect(image).toMatchObject({bitsPerSample: bits, depth: "uchar"});
      expect(Array.from(buffered.data16 ?? [])).toEqual(expected);
      expect(retained.storedData16).toBeDefined();
      const high = await storage.read(retained.storedData16!.position, expected.length * 2);
      expect(Array.from(new Uint16Array(high.buffer, high.byteOffset, expected.length))).toEqual(expected);
      for (const depth of [undefined, 8, 16] as const) {
        const options = depth === undefined ? {} : {tiffIntegerDepth: depth};
        const output = encodeTiffImage(buffered, options);
        const chunks: Uint8Array[] = [];
        for await (const chunk of encodeTiffFromStorage(retained, storage, signal, options)) chunks.push(chunk);
        for (const encoded of [output, Buffer.concat(chunks)]) {
          const decoded = decodeTiffImage(encoded);
          if (depth === 8) expect(Array.from(decoded.data)).toEqual(expected.map(value => Math.round(value / 257)));
          else expect(Array.from(decoded.data16 ?? [])).toEqual(expected);
        }
      }
    } finally {await storage.close();}
  });
}

it("accounts for the palette color plane in retained storage", async () => {
  const {bytes, width, height} = fixture(8, true, 1, 1, false);
  const signal = new AbortController().signal;
  const fixtureFs8 = createMemoryFuseFileSystem();
  onTestFinished(() => fixtureFs8.destroy());
  const storage = new PagedStorage({fs: fixtureFs8, cwd: "/", env: {}, signal});
  const allocate = storage.allocate.bind(storage), reason = new Error("storage budget exhausted");
  const allocation = vi.spyOn(storage, "allocate").mockImplementation(length => {
    if (length === width * height * 8) throw reason;
    return allocate(length);
  });
  try {
    await expect(decodeTiffToStorage({size: bytes.length, async read(at, count) {return bytes.subarray(at, at + count);}}, storage, signal)).rejects.toBe(reason);
    expect(allocation).toHaveBeenCalledWith(width * height * 8);
  } finally {await storage.close();}
});
