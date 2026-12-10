import { readFuseDirectory, createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import {deflateSync, inflateSync} from "node:zlib";
import {readFileSync} from "node:fs";
import { onTestFinished, expect, it, vi } from "vitest";

import {PagedStorage} from "@poe-code/safe-fs/storage";
import {decodePngImage, encodePngImage} from "./png.js";
import {decodePngToStorage, encodePngFromStorage} from "./png-storage.js";

function chunk(name: string, data: Uint8Array): Uint8Array {
  const result = new Uint8Array(data.length + 12);
  new DataView(result.buffer).setUint32(0, data.length);
  result.set(new TextEncoder().encode(name), 4); result.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of result.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  new DataView(result.buffer).setUint32(result.length - 4, (crc ^ 0xffffffff) >>> 0);
  return result;
}
function png(width: number, height: number, raw: Uint8Array, depth = 8, color = 6, extras: Uint8Array[] = [], interlace = false): Uint8Array {
  const header = new Uint8Array(13); const view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height); header[8] = depth; header[9] = color; header[12] = interlace ? 1 : 0;
  const compressed = deflateSync(raw);
  const chunks = [Uint8Array.of(137,80,78,71,13,10,26,10), chunk("IHDR", header), ...extras];
  for (let start = 0; start < compressed.length; start += 113) chunks.push(chunk("IDAT", compressed.subarray(start, start + 113)));
  chunks.push(chunk("IEND", new Uint8Array()));
  return Buffer.concat(chunks);
}
function source(bytes: Uint8Array) {
  const borrowed = new Uint8Array(4096);
  return {size: bytes.length, read: vi.fn(async (offset: number, length: number) => {
    expect(length).toBeLessThanOrEqual(4096);
    borrowed.fill(0); borrowed.set(bytes.subarray(offset, offset + length));
    return borrowed.subarray(0, length);
  })};
}
function backing() {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const storage = new PagedStorage({fs: fs, cwd: "/", env: {}, signal: new AbortController().signal}, 1);
  expect(fs).not.toHaveProperty("readFile");
  expect(fs).not.toHaveProperty("writeFile");
  return {fs, storage};
}

it.each([
  {depth:4,color:0,raw:[0,0x90],extras:[chunk("bKGD",Uint8Array.of(0,15))],backgroundColor:{r:255,g:255,b:255,a:255}},
  {depth:8,color:2,raw:[0,10,20,30],extras:[chunk("bKGD",Uint8Array.of(0,40,0,50,0,60))],backgroundColor:{r:40,g:50,b:60,a:255}},
  {depth:16,color:0,raw:[0,255,255],extras:[chunk("bKGD",Uint8Array.of(128,128))],backgroundColor:{r:128,g:128,b:128,a:255}},
  {depth:8,color:3,raw:[0,0],extras:[chunk("PLTE",Uint8Array.of(10,20,30)),chunk("bKGD",Uint8Array.of(0))],backgroundColor:{r:10,g:20,b:30,a:255}},
])("preserves PNG background metadata at depth=$depth color=$color", async ({depth,color,raw,extras,backgroundColor}) => {
  const bytes=png(1,1,Uint8Array.from(raw),depth,color,extras), {storage}=backing();
  try {
    expect(decodePngImage(bytes).backgroundColor).toEqual(backgroundColor);
    expect((await decodePngToStorage(source(bytes),storage,new AbortController().signal)).backgroundColor).toEqual(backgroundColor);
  } finally {await storage.close();}
});

it("decodes a zlib PNG wider than the working window through bounded borrowed ranges and caller backing", async () => {
  const width = 2053, height = 23, row = 1 + width * 4;
  const raw = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    raw.set([x & 255, y, (x + y) & 255, 255], y * row + 1 + x * 4);
  }
  const input = source(png(width, height, raw)); const {fs, storage} = backing();
  const write = vi.spyOn(storage, "write");
  try {
    const image = await decodePngToStorage(input, storage, new AbortController().signal);
    expect(image).toMatchObject({width, height, format: "png", channels: 4});
    for (const [x, y] of [[0,0], [2052,22], [1023,11]]) {
      expect([...await storage.read(image.position + (y! * width + x!) * 4, 4)]).toEqual([x! & 255, y, (x! + y!) & 255, 255]);
    }
    expect(write.mock.calls.every(([,bytes]) => bytes.length <= 4096)).toBe(true);
  } finally {await storage.close();}
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

it("preserves packed palette transparency without expanding whole scanlines", async () => {
  const input = source(png(4, 1, Uint8Array.of(0, 0b00011011), 2, 3, [
    chunk("PLTE", Uint8Array.of(10,20,30,40,50,60,70,80,90,100,110,120)), chunk("tRNS", Uint8Array.of(0,80,160))
  ]));
  const {storage} = backing();
  try {
    const image = await decodePngToStorage(input, storage, new AbortController().signal);
    expect([...await storage.read(image.position, 16)]).toEqual([10,20,30,0,40,50,60,80,70,80,90,160,100,110,120,255]);
  } finally {await storage.close();}
});

it.each([0, 2])("compares the complete PNG transparency key for 8-bit color=%i", async color => {
  const bytes = png(1, 1, Uint8Array.from(color === 0 ? [0, 17] : [0, 17, 34, 51]), 8, color,
    [chunk("tRNS", Uint8Array.from(color === 0 ? [1, 17] : [1, 17, 0, 34, 0, 51]))]);
  const expected = Uint8Array.from(color === 0 ? [17, 17, 17, 255] : [17, 34, 51, 255]);
  expect(decodePngImage(bytes).data).toEqual(expected);
  const {storage} = backing();
  try {
    const image = await decodePngToStorage(source(bytes), storage, new AbortController().signal);
    expect(await storage.read(image.position, 4)).toEqual(expected);
  } finally {await storage.close();}
});

it("matches independent pixel vectors in buffered and retained PNG decoders", async () => {
  const vectors = readFileSync(new URL("../../../safe-bash-byte-codec-engine/tests/fixtures/png-pixels.txt", import.meta.url), "utf8");
  for (const line of vectors.trim().split("\n").filter(line => !line.startsWith("#"))) {
    const [depthText, colorText, widthText, raw, palette, transparency, expectedText] = line.split(" ");
    const [depth, color, width] = [depthText, colorText, widthText].map(Number) as [number, number, number];
    const hex = (text: string) => Uint8Array.from(Buffer.from(text === "-" ? "" : text, "hex"));
    const extras = [palette === "-" ? undefined : chunk("PLTE", hex(palette!)), transparency === "-" ? undefined : chunk("tRNS", hex(transparency!))].filter((chunk): chunk is Uint8Array => !!chunk);
    const bytes = png(width, 1, Buffer.concat([Uint8Array.of(0), hex(raw!)]), depth, color, extras);
    const expected = Buffer.from(expectedText!, "hex");
    const rgba = Uint8Array.from({length: width * 4}, (_, i) => expected[i * 2]!);
    const rgba16 = Uint16Array.from({length: width * 4}, (_, i) => expected.readUInt16BE(i * 2));
    const buffered = decodePngImage(bytes);
    expect(buffered.data, line).toEqual(rgba);
    if (depth === 16) expect(buffered.data16, line).toEqual(rgba16);
    const {storage} = backing();
    try {
      const retained = await decodePngToStorage(source(bytes), storage, new AbortController().signal);
      expect(await storage.read(retained.position, rgba.length), line).toEqual(rgba);
      if (depth === 16) {
        const wide = await storage.read(retained.storedData16!.position, rgba16.byteLength);
        expect(new Uint16Array(wide.buffer, wide.byteOffset, rgba16.length), line).toEqual(rgba16);
      }
    } finally {await storage.close();}
  }
});

it("expands RGB in place across overlapping Wasm windows and row boundaries", () => {
  const width = 8195, height = 3, rowLength = width * 3 + 1;
  const raw = new Uint8Array(rowLength * height);
  const expected = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const pixel = [x & 255, (x * 73 + y) & 255, (x + y * 97) & 255];
    raw.set(pixel, y * rowLength + 1 + x * 3);
    expected.set([...pixel, 255], (y * width + x) * 4);
  }
  expect(decodePngImage(png(width, height, raw, 8, 2)).data).toEqual(expected);
});

it.each([false, true])("retains indexed Sub history across storage chunks, interlace=%s", async interlace => {
  const width = 2051, height = 3, raw = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw[y * (width + 1) + x + 1] = (x * 197 + y * 73) & 255;
  const palette = Uint8Array.from({length: 768}, (_, i) => Math.floor(i / 3));
  const bytes = png(width, height, raw, 8, 3, [chunk("PLTE", palette)]);
  const {storage} = backing(), signal = new AbortController().signal;
  try {
    const image = await decodePngToStorage(source(bytes), storage, signal);
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodePngFromStorage(image, storage, signal, {pngColorType: 3, pngBitDepth: 8, pngInterlace: interlace})) chunks.push(chunk);
    const encoded = Buffer.concat(chunks);
    expect([encoded[24], encoded[25]]).toEqual([8, 3]);
    expect(decodePngImage(encoded).data).toEqual(decodePngImage(bytes).data);
  } finally {await storage.close();}
});

for (const depth of [8, 16]) for (const color of [0, 2, 4, 6])
it.each([false, true])(`preserves exact Sub residuals across retained chunks, depth=${depth}, color=${color}, interlace=%s`, async interlace => {
  const width = 1031, height = 3, channels = color === 0 ? 1 : color === 2 ? 3 : color === 4 ? 2 : 4;
  const stride = channels * depth / 8, rowLength = width * stride + 1;
  const raw = new Uint8Array(rowLength * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let channel = 0; channel < channels; channel++) {
    const sample = (x * 197 + y * 311 + channel * 73 + 11) & ((1 << depth) - 1);
    const offset = y * rowLength + 1 + (x * channels + channel) * depth / 8;
    if (depth === 16) raw[offset] = sample >>> 8;
    raw[offset + depth / 8 - 1] = sample & 255;
  }
  const {storage} = backing(), signal = new AbortController().signal;
  const read = vi.spyOn(storage, "read");
  try {
    const image = await decodePngToStorage(source(png(width, height, raw, depth, color)), storage, signal);
    const chunks: Uint8Array[] = [];
    for await (const bytes of encodePngFromStorage(image, storage, signal, {pngColorType: color, pngBitDepth: depth, pngInterlace: interlace})) chunks.push(bytes);
    const encoded = Buffer.concat(chunks), idat: Uint8Array[] = [];
    expect([encoded[24], encoded[25], encoded[28]]).toEqual([depth, color, Number(interlace)]);
    for (let offset = 8; offset < encoded.length;) {
      const length = encoded.readUInt32BE(offset);
      if (encoded.toString("ascii", offset + 4, offset + 8) === "IDAT") idat.push(encoded.subarray(offset + 8, offset + 8 + length));
      offset += length + 12;
    }
    const expected: number[] = [];
    const passes = interlace ? [[0,0,8,8], [4,0,8,8], [0,4,4,8], [2,0,4,4], [0,2,2,4], [1,0,2,2], [0,1,1,2]] : [[0,0,1,1]];
    for (const [x0, y0, dx, dy] of passes as [number, number, number, number][]) {
      for (let y = y0; y < height; y += dy) {
        expected.push(1);
        for (let x = x0; x < width; x += dx) for (let byte = 0; byte < stride; byte++) {
          const value = raw[y * rowLength + 1 + x * stride + byte]!;
          const previous = x === x0 ? 0 : raw[y * rowLength + 1 + (x - dx) * stride + byte]!;
          expected.push((value - previous) & 255);
        }
      }
    }
    expect(inflateSync(Buffer.concat(idat))).toEqual(Buffer.from(expected));
    expect(read.mock.calls.every(([, length]) => length <= 4096)).toBe(true);
  } finally {await storage.close();}
});

it("preserves cancellation identity and does not acquire backing after pre-abort", async () => {
  const signal = AbortSignal.abort({reason: "caller stopped"});
  const input = source(png(1, 1, Uint8Array.of(0,1,2,3,4))); const {storage} = backing();
  try {await expect(decodePngToStorage(input, storage, signal)).rejects.toBe(signal.reason);}
  finally {await storage.close();}
  expect(input.read).not.toHaveBeenCalled();
});

it.each([false, true])("reconstructs all PNG filters and Adam7 scattering (interlace=%s)", async interlace => {
  const width = 19, height = 17;
  const pixel = (x: number, y: number) => [x * 11 & 255, y * 13 & 255, x * y & 255, (x + y) * 7 & 255];
  const parts: number[] = [];
  const passes = interlace ? [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]] : [[0,0,1,1]];
  for (const [x0,y0,dx,dy] of passes as [number,number,number,number][]) {
    let previous: number[] = [];
    for (let y = y0; y < height; y += dy) {
      const row: number[] = [];
      for (let x = x0; x < width; x += dx) row.push(...pixel(x,y));
      if (!row.length) continue;
      const filter = y % 5; parts.push(filter);
      for (let index = 0; index < row.length; index++) {
        const a = row[index - 4] ?? 0, b = previous[index] ?? 0, c = previous[index - 4] ?? 0;
        const p = a + b - c, distances = [Math.abs(p-a), Math.abs(p-b), Math.abs(p-c)];
        const paeth = [a,b,c][distances.indexOf(Math.min(...distances))]!;
        const predictor = [0,a,b,Math.floor((a+b)/2),paeth][filter]!;
        parts.push((row[index]! - predictor) & 255);
      }
      previous = row;
    }
  }
  const {storage} = backing();
  try {
    const image = await decodePngToStorage(source(png(width,height,Uint8Array.from(parts),8,6,[],interlace)),storage,new AbortController().signal);
    const expected: number[] = [];
    for (let y=0;y<height;y++) for(let x=0;x<width;x++) expected.push(...pixel(x,y));
    expect([...await storage.read(image.position, expected.length)]).toEqual(expected);
  } finally {await storage.close();}
});

it.each([
  {depth: 1, color: 0, raw: [0, 0b01000000], expected: [0,0,0,255,255,255,255,255]},
  {depth: 4, color: 0, raw: [0, 0x3c], expected: [51,51,51,255,204,204,204,255]},
  {depth: 8, color: 4, raw: [0, 51, 80, 204, 160], expected: [51,51,51,80,204,204,204,160]},
  {depth: 16, color: 0, raw: [0, 51, 1, 204, 2], expected: [51,51,51,255,204,204,204,255]},
  {depth: 16, color: 2, raw: [0, 1,2,3,4,5,6,7,8,9,10,11,12], expected: [1,3,5,255,7,9,11,255]},
  {depth: 16, color: 6, raw: [0, 1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16], expected: [1,3,5,7,9,11,13,15]}
])("preserves depth=$depth color=$color samples", async ({depth,color,raw,expected}) => {
  const {storage} = backing();
  try {
    const image = await decodePngToStorage(source(png(2,1,Uint8Array.from(raw),depth,color)),storage,new AbortController().signal);
    expect([...await storage.read(image.position,8)]).toEqual(expected);
  } finally {await storage.close();}
});

it("rejects complete zlib data with a truncated PNG scanline", async () => {
  const {storage} = backing();
  try {await expect(decodePngToStorage(source(png(2,1,Uint8Array.of(0,1,2,3,4))),storage,new AbortController().signal)).rejects.toThrow("Truncated PNG image data");}
  finally {await storage.close();}
});

it("awaits backing writes before pulling more input and preserves cancellation during backpressure", async () => {
  const {storage} = backing();
  const input = source(png(3000,1,new Uint8Array(12001)));
  const controller = new AbortController();
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>(resolve => {entered=resolve;});
  const gate = new Promise<void>(resolve => {release=resolve;});
  vi.spyOn(storage,"write").mockImplementationOnce(async () => {entered(); await gate;});
  const pending = decodePngToStorage(input,storage,controller.signal);
  await ready;
  const reads = input.read.mock.calls.length;
  await Promise.resolve(); await Promise.resolve();
  expect(input.read).toHaveBeenCalledTimes(reads);
  const reason = {cancel:"backing stalled"}; controller.abort(reason); release();
  try {await expect(pending).rejects.toBe(reason);}
  finally {await storage.close();}
});

it("rejects malformed sample layouts before allocating pixel backing", async () => {
  const {storage} = backing(); const allocate = vi.spyOn(storage,"allocate");
  try {await expect(decodePngToStorage(source(png(1,1,Uint8Array.of(0),255,6)),storage,new AbortController().signal)).rejects.toThrow("Unsupported PNG encoding");}
  finally {await storage.close();}
  expect(allocate).not.toHaveBeenCalled();
});

for (const interlace of [false, true])
it.each([
  {color: 0, samples: [0x1234], expected: [0x1234, 0x1234, 0x1234, 65535]},
  {color: 2, samples: [0x1234, 0x5678, 0x9abc], expected: [0x1234, 0x5678, 0x9abc, 65535]},
  {color: 4, samples: [0x1234, 0x5678], expected: [0x1234, 0x1234, 0x1234, 0x5678]},
  {color: 6, samples: [0x1234, 0x5678, 0x9abc, 0xdef0], expected: [0x1234, 0x5678, 0x9abc, 0xdef0]}
])(`retains low PNG sample bytes for color=$color, interlace=${interlace}`, async ({color, samples, expected}) => {
  const width = 521, height = 3, raw: number[] = [];
  const passes = interlace ? [[0,0,8,8], [4,0,8,8], [0,4,4,8], [2,0,4,4], [0,2,2,4], [1,0,2,2], [0,1,1,2]] : [[0,0,1,1]];
  for (const [x0, y0, dx, dy] of passes) {
    for (let y = y0!; y < height; y += dy!) {
      raw.push(0);
      for (let x = x0!; x < width; x += dx!) for (const sample of samples) raw.push(sample >>> 8, sample & 255);
    }
  }
  const bytes = png(width, height, Uint8Array.from(raw), 16, color, [], interlace);
  const buffered = decodePngImage(bytes), {storage} = backing();
  expect(Array.from(buffered.data16!)).toEqual(Array.from({length: width * height * 4}, (_, i) => expected[i % 4]));
  for (const consumeInput of [false, true]) {
    const encoded = encodePngImage(decodePngImage(bytes), {consumeInput});
    expect(encoded[24]).toBe(16);
    expect(decodePngImage(encoded).data16).toEqual(buffered.data16);
  }
  const read = vi.spyOn(storage, "read"), write = vi.spyOn(storage, "write");
  try {
    const retained = await decodePngToStorage(source(bytes), storage, new AbortController().signal);
    expect(read.mock.calls.every(([,length]) => length <= 4096)).toBe(true);
    expect(write.mock.calls.every(([,data]) => data.length <= 4096)).toBe(true);
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodePngFromStorage(retained, storage, new AbortController().signal)) chunks.push(chunk);
    const encoded = Buffer.concat(chunks);
    expect(encoded[24]).toBe(16);
    expect(decodePngImage(encoded).data16).toEqual(buffered.data16);
    expect(read.mock.calls.every(([,length]) => length <= 4096)).toBe(true);
    const samples16 = await storage.read(retained.storedData16!.position, retained.storedData16!.length * 2);
    expect(new Uint16Array(samples16.buffer, samples16.byteOffset, samples16.length / 2)).toEqual(buffered.data16);
  } finally {await storage.close();}
});

it.each([false, true])("checks CRC across bounded reads of a large IDAT, corrupt=%s", async corrupt => {
  const raw = new Uint8Array(8193);
  for (let i = 1; i < raw.length; i++) raw[i] = i % 251;
  const idat = chunk("IDAT", deflateSync(raw, {level: 0}));
  expect(idat.length).toBeGreaterThan(8192);
  if (corrupt) idat[5000]! ^= 1;
  const bytes = Buffer.concat([
    png(2048, 1, raw).subarray(0, 33), idat, chunk("IEND", new Uint8Array())
  ]);
  const {storage} = backing();
  try {
    const decoded = decodePngToStorage(source(bytes), storage, new AbortController().signal);
    if (corrupt) await expect(decoded).rejects.toThrow("PNG IDAT CRC mismatch");
    else {
      const image = await decoded;
      expect(await storage.read(image.position, 4096)).toEqual(raw.subarray(1, 4097));
    }
  } finally { await storage.close(); }
});

for (const color of [0, 2, 3]) for (const duplicate of [false, true]) {
  it(`keeps the first PNG transparency key (color=${color}, duplicate=${duplicate})`, async () => {
    const gray = color === 0, indexed = color === 3;
    const extras = indexed ? [chunk("PLTE", Uint8Array.of(17,34,51,68,85,102))] : [];
    extras.push(chunk("tRNS", Uint8Array.from(indexed ? [0,255] : gray ? [0,17] : [0,17,0,34,0,51])));
    if (duplicate) extras.push(chunk("tRNS", Uint8Array.from(indexed ? [255,0] : gray ? [0,68] : [0,68,0,85,0,102])));
    const bytes = png(2,1,Uint8Array.from(indexed ? [0,0,1] : gray ? [0,17,68] : [0,17,34,51,68,85,102]),8,color,extras);
    const expected = Uint8Array.from(gray ? [17,17,17,0,68,68,68,255] : [17,34,51,0,68,85,102,255]);
    const {storage} = backing();
    try {
      const buffered = decodePngImage(bytes);
      const stored = await decodePngToStorage(source(bytes),storage,new AbortController().signal);
      expect(buffered.data).toEqual(expected);
      expect(await storage.read(stored.position,8)).toEqual(expected);
      expect(buffered.decodeWarnings ?? []).toEqual(duplicate ? ["Duplicate PNG tRNS"] : []);
      expect(stored.decodeWarnings ?? []).toEqual(buffered.decodeWarnings ?? []);
    } finally {await storage.close();}
  });
}

it.each([0, 1, 2, 3, 4])("validates grayscale tRNS length=%i in both decoders", async length => {
  const transparency = new Uint8Array(length);
  if (length >= 2) transparency[1] = 17;
  const bytes = png(2, 1, Uint8Array.of(0, 17, 68), 8, 0, [chunk("tRNS", transparency)]);
  const expected = Uint8Array.of(17, 17, 17, length === 2 ? 0 : 255, 68, 68, 68, 255);
  const {storage} = backing();
  try {
    const buffered = decodePngImage(bytes);
    const stored = await decodePngToStorage(source(bytes), storage, new AbortController().signal);
    expect(buffered.data).toEqual(expected);
    expect(await storage.read(stored.position, 8)).toEqual(expected);
    expect(buffered.channels).toBe(length === 2 ? 4 : 1);
    expect(stored.channels).toBe(buffered.channels);
  } finally {await storage.close();}
});
