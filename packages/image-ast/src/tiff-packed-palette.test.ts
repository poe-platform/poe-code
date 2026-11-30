import {deflateSync} from "node:zlib";
import {expect, it} from "vitest";
import {MemoryFileSystem} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {decodeTiffImage} from "./codecs/netpbm.js";
import {decodeTiffToStorage} from "./codecs/tiff-input-storage.js";

function fixture(bits: number, little: boolean, fillOrder: number, compression: number, tiled: boolean, width = tiled ? 19 : 11) {
  const height = 3, colors = 2 ** bits;
  const chunkWidth = tiled ? 16 : width, chunkHeight = tiled ? 16 : 2;
  const stride = Math.ceil(chunkWidth * bits / 8);
  const indexAt = (x: number, y: number) => (x + y * 3) % colors;
  const rgb = (index: number) => [index * 17, 255 - index * 13, 32 + index * 7];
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
    [262, 3, [3]], [266, 3, [fillOrder]], [277, 3, [1]],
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
      const storage = new PagedStorage({fs: new MemoryFileSystem(), cwd: "/", env: {}, signal});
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
      const storage = new PagedStorage({fs: new MemoryFileSystem(), cwd: "/", env: {}, signal});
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
      const storage = new PagedStorage({fs: new MemoryFileSystem(), cwd: "/", env: {}, signal});
      try {
        await expect((async () => retained ? decodeTiffToStorage({size: bytes.length, async read(at, count) {return bytes.subarray(at, at + count);}}, storage, signal) : decodeTiffImage(bytes))()).rejects.toThrow(malformed === "palette" ? "TIFF ColorMap" : "Truncated TIFF");
      } finally {await storage.close();}
    });
  }
}
