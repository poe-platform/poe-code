import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { encodeFlate } from "../cos/filters.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { renderRetainedPagePixels } from "../render/retained-page-pixels.js";
import { PdfFileSource } from "../source.js";
import { decodeSamplesToRgbaAsync, extractDocumentImages } from "./images.js";
import { PdfRetainedDecodedImage } from "./retained-decoded-image.js";
import { decodeRetainedSampleRows } from "./retained-samples.js";

const rgb = { colorSpace: "rgb", components: 3 } as const;
const decodes: ReadonlyArray<ReadonlyArray<readonly [number, number]> | undefined> = [
  undefined, [[1, 0], [1, 0], [1, 0]], [[0.2, 0.8], [0.1, 0.6], [0.4, 0.9]], [[-1, 2], [2, -1], [-0.5, 0.5]],
];

// Construct byte-padded rows from binary strings independently of the decoder.
function fixture(width: number, height: number, bpc: number, decode = decodes[0]) {
  const maximum = 2 ** bpc - 1, bytes: number[] = [], expected: number[] = [];
  for (let y = 0; y < height; y++) {
    let bits = "";
    for (let x = 0; x < width; x++) {
      for (let channel = 0; channel < 3; channel++) {
        const sample = (y * width * 3 + x * 3 + channel + 1) % (maximum + 1);
        bits += sample.toString(2).padStart(bpc, "0");
        const [low, high] = decode?.[channel] ?? [0, 1];
        expected.push(Math.round(255 * Math.max(0, Math.min(1, low + sample / maximum * (high - low)))));
      }
      expected.push(255);
    }
    bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, "1");
    for (let at = 0; at < bits.length; at += 8) bytes.push(Number.parseInt(bits.slice(at, at + 8), 2));
  }
  return { bytes: new Uint8Array(bytes), expected: new Uint8Array(expected) };
}
function source(bytes: Uint8Array) {
  return { size: bytes.length, chunkBytes: 2, read: vi.fn(async (at: number, length: number) => bytes.slice(at, at + length)) };
}
async function collect(rows: AsyncIterable<Uint8Array>) {
  const bytes: number[] = [];
  for await (const row of rows) bytes.push(...row);
  return new Uint8Array(bytes);
}

it.each([1, 2, 4])("decodes a white RGB pixel at %i bits in both sample APIs", async bpc => {
  const bytes = new Uint8Array(bpc === 1 ? [0xe0] : bpc === 2 ? [0xfc] : [0xff, 0xf0]);
  const expected = new Uint8Array([255, 255, 255, 255]);
  expect(await decodeSamplesToRgbaAsync([bytes, 1, 1, bpc, rgb])).toEqual(expected);
  expect(await collect(decodeRetainedSampleRows(source(bytes), 1, 1, bpc, rgb))).toEqual(expected);
});

it.each([1, 2, 4])("decodes %i-bit RGB rows with odd/even widths, padding and per-channel Decode", async bpc => {
  for (const width of [1, 2, 7, 8]) for (const decode of decodes) {
    const { bytes, expected } = fixture(width, 3, bpc, decode);
    expect(await decodeSamplesToRgbaAsync([bytes, width, 3, bpc, rgb, undefined, decode])).toEqual(expected);
    expect(await collect(decodeRetainedSampleRows(source(bytes), width, 3, bpc, rgb, decode ? { decode } : {}))).toEqual(expected);
    // Trailing stream bytes cannot turn a packed image into RGB8.
    const trailing = new Uint8Array(width * 3 * 3).fill(255); trailing.set(bytes);
    expect(await decodeSamplesToRgbaAsync([trailing, width, 3, bpc, rgb, undefined, decode])).toEqual(expected);
    expect(await collect(decodeRetainedSampleRows(source(trailing), width, 3, bpc, rgb, decode ? { decode } : {}))).toEqual(expected);
  }
});

it.each([1, 2, 4])("keeps whole-image black fallback for truncated %i-bit RGB", async bpc => {
  const { bytes } = fixture(7, 3, bpc);
  const expected = Uint8Array.from({ length: 7 * 3 * 4 }, (_, i) => i % 4 === 3 ? 255 : 0);
  for (const size of [0, 1, bytes.length - 1]) {
    const truncated = bytes.slice(0, size);
    expect(await decodeSamplesToRgbaAsync([truncated, 7, 3, bpc, rgb, undefined, decodes[1]])).toEqual(expected);
    expect(await collect(decodeRetainedSampleRows(source(truncated), 7, 3, bpc, rgb, { decode: decodes[1]! }))).toEqual(expected);
  }
});

it.each([1, 2, 4])("bounds retained %i-bit RGB memory, output, reads and cancellation", async bpc => {
  const width = 7, height = 100, input = source(new Uint8Array(Math.ceil(width * 3 * bpc / 8) * height).fill(255));
  const working = Math.ceil(width * 3 * bpc / 8) + width * 4 + input.chunkBytes;
  await expect(decodeRetainedSampleRows(input, width, height, bpc, rgb, { maxWorkingBytes: working - 1 }).next()).rejects.toMatchObject({ code: "E_LIMIT" });
  await expect(decodeRetainedSampleRows(input, width, height, bpc, rgb, { maxOutputBytes: width * height * 4 - 1 }).next()).rejects.toMatchObject({ code: "E_LIMIT" });
  expect(input.read).not.toHaveBeenCalled();
  const abort = new AbortController(), rows = decodeRetainedSampleRows(input, width, height, bpc, rgb, { maxWorkingBytes: working, signal: abort.signal });
  const first = (await rows.next()).value!;
  expect(first).toEqual(new Uint8Array(width * 4).fill(255));
  expect(first.buffer.byteLength).toBe(width * 4);
  const reads = input.read.mock.calls.length;
  await Promise.resolve(); expect(input.read).toHaveBeenCalledTimes(reads);
  expect(input.read.mock.calls.every(([, length]) => length <= input.chunkBytes)).toBe(true);
  abort.abort(new Error("stop packed RGB"));
  await expect(rows.next()).rejects.toThrow("stop packed RGB");
  expect(input.read).toHaveBeenCalledTimes(reads);
});

for (const bpc of [1, 2, 4]) it.each([false, true])(`extracts and renders ${bpc}-bit RGB PDFs (Flate=%s)`, async flate => {
  const width = 7, height = 3, decode = decodes[3]!;
  const { bytes, expected } = fixture(width, height, bpc, decode);
  const doc = PdfDocument.create(), page = doc.addPage([width * 4, height * 4]);
  const image = cosStream(cosDict({
    Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(width), Height: cosNumber(height),
    BitsPerComponent: cosNumber(bpc), ColorSpace: cosName("DeviceRGB"), Interpolate: { kind: "boolean", value: false },
    Decode: cosArray(decode.flat().map(value => cosNumber(value))), ...(flate ? { Filter: cosName("FlateDecode") } : {}),
  }), flate ? encodeFlate(bytes) : bytes);
  dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ Im: doc.cos.allocateObject(image) }) }));
  page.setRawContentStream(`q ${width * 4} 0 0 ${height * 4} 0 0 cm /Im Do Q`);
  expect(extractDocumentImages(doc.cos)[0]!.bitmap.data).toEqual(expected);
  const checkCenters = (pixels: Uint8Array) => {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = ((y * 4 + 2) * width * 4 + x * 4 + 2) * 4, pixel = (y * width + x) * 4;
      expect(pixels.slice(at, at + 4)).toEqual(expected.slice(pixel, pixel + 4));
    }
  };
  checkCenters(page.renderToBitmap({ scale: 1 }).data);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
  const storage = { fs, directory: "/scratch" }, input = await PdfFileSource.open(fs, "/input");
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal });
  const retained = await PdfRetainedDocument.open(input, storage), images = retained.images(), pages = retained.pages();
  try {
    const decoded = await PdfRetainedDecodedImage.open(retained, (await images.next()).value!, storage, { chunkBytes: 7 });
    try { expect(await collect(decoded.rows())).toEqual(expected); }
    finally { await decoded.close(); }
    const rendered = await renderRetainedPagePixels((await pages.next()).value!, storage, { scale: 1, imageStorage: backing });
    checkCenters(await collect(rendered.pixels));
  } finally { await images.return(); await pages.return(); await retained.close(); await backing.close(); await input.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
