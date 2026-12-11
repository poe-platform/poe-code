import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {expect, it, onTestFinished, vi} from "vitest";
import type {SharpInputOptions} from "./ast.js";
import {decodeImage} from "./codecs/index.js";
import {decodeRawResource} from "./codecs/resource-storage.js";
import {tryImageFile} from "./image-file.js";
import sharp from "./index.js";

for (const format of ["ppm", "png"] as const)
for (const depth of ["uchar", "ushort"] as const)
for (const channels of [1, 2, 3, 4] as const)
it(`batches public raw ${depth}/${channels} to ${format} source reads with exact pixels`, async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const raw = {width: 257, height: 19, channels, depth};
  const bytes = Uint8Array.from({length: raw.width * raw.height * channels * (depth === "ushort" ? 2 : 1)}, (_, i) => (i * 43 + Math.floor(i / 7) + 17) % 256);
  await writeFuseFile(fs, "/input", bytes);
  const read = vi.spyOn(fs, "read"), anonymous = vi.spyOn(fs, "createAnonymous");
  const info = await tryImageFile("/input", `/output.${format}`, {filesystem: fs, raw}, {format});
  const lengths = read.mock.calls.map(call => call[3]);
  expect(info).toMatchObject({width: raw.width, height: raw.height, format});
  expect(anonymous).not.toHaveBeenCalled();
  expect(lengths.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096));
  expect(Math.max(...lengths)).toBeLessThanOrEqual(4096);
  expect(lengths.reduce((sum, length) => sum + length, 0)).toBe(bytes.length);
  const output = await readFuseFile(fs, `/output.${format}`);
  const expected = sharp(bytes, {raw}).toFormat(format).toBufferSync();
  if (format === "ppm") expect(output).toEqual(new Uint8Array(expected));
  else {
    const actualPixels = decodeImage(output), expectedPixels = decodeImage(expected);
    expect(Buffer.compare(actualPixels.data, expectedPixels.data)).toBe(0);
    expect(actualPixels.data16).toEqual(expectedPixels.data16);
  }
  if (format === "ppm" && depth === "uchar" && channels === 3) expect(output.subarray(output.length - bytes.length)).toEqual(bytes);
});

for (const depth of ["uchar", "char", "ushort", "short", "uint", "int", "float", "double"] as const)
for (const channels of [1, 2, 3, 4] as const)
for (const truncated of [false, true])
it(`keeps raw ${depth}/${channels} samples across borrowed source pages (truncated=${truncated})`, async () => {
  const raw: NonNullable<SharpInputOptions["raw"]> = {width: 1031, height: 5, channels, depth, premultiplied: true};
  const sampleBytes = depth === "double" ? 8 : ["float", "uint", "int"].includes(depth) ? 4 : ["ushort", "short"].includes(depth) ? 2 : 1;
  const bytes = Uint8Array.from({length: truncated ? 4103 : raw.width * raw.height * channels * sampleBytes}, (_, i) => (i * 43 + Math.floor(i / 7) + 17) % 256);
  const borrowed = new Uint8Array(4096), memory = new Uint8Array(raw.width * raw.height * 12);
  let allocated = 0;
  const read = vi.fn(async (position: number, length: number) => {
    expect(length).toBeLessThanOrEqual(borrowed.length);
    borrowed.fill(39);
    borrowed.set(bytes.subarray(position, position + length));
    return borrowed.subarray(0, length);
  });
  const storage = {
    allocate(length: number) {const position = allocated; allocated += length; return position;},
    async read(position: number, length: number) {return memory.subarray(position, position + length);},
    async write(position: number, data: Uint8Array) {
      expect(data.length).toBeLessThanOrEqual(4096);
      memory.set(data, position);
    }
  };
  const actual = await decodeRawResource({size: bytes.length, read}, storage, {raw}, new AbortController().signal);
  const expected = decodeImage(bytes, {raw});
  expect(Buffer.compare(memory.subarray(actual.position, actual.position + expected.data.length), expected.data)).toBe(0);
  if (expected.data16) expect(Buffer.compare(memory.subarray(actual.storedData16!.position, actual.storedData16!.position + expected.data16.byteLength), new Uint8Array(expected.data16.buffer))).toBe(0);
  expect(read).toHaveBeenCalledTimes(Math.ceil(bytes.length / 4096));
});

it("completes partial provider reads before decoding a source page", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const raw = {width: 257, height: 7, channels: 3 as const};
  const bytes = Uint8Array.from({length: raw.width * raw.height * 3}, (_, i) => (i * 31 + Math.floor(i / 5)) % 256);
  await writeFuseFile(fs, "/input", bytes);
  const original = fs.read.bind(fs);
  vi.spyOn(fs, "read").mockImplementation((ino, fh, position, length, options) => original(ino, fh, position, Math.min(127, length), options));
  await tryImageFile("/input", "/output.ppm", {filesystem: fs, raw}, {format: "ppm"});
  expect((await readFuseFile(fs, "/output.ppm")).subarray(-bytes.length)).toEqual(bytes);
});

it.each(["abort", "empty", "oversized", "error"])("closes the raw input and preserves existing output after a later source page %s", async phase => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const raw = {width: 257, height: 19, channels: 3 as const}, controller = new AbortController(), reason = new Error(phase);
  const before = Uint8Array.of(7, 8, 9);
  await writeFuseFile(fs, "/input", new Uint8Array(raw.width * raw.height * 3));
  await writeFuseFile(fs, "/output.ppm", before);
  const original = fs.read.bind(fs), release = vi.spyOn(fs, "release"), publish = vi.spyOn(fs, "publish");
  const read = vi.spyOn(fs, "read").mockImplementation(async (ino, fh, position, length, options) => {
    if (position >= 4096n) {
      if (phase === "abort") controller.abort(reason);
      if (phase === "empty") return new Uint8Array();
      if (phase === "oversized") return new Uint8Array(length + 1);
      throw reason;
    }
    return original(ino, fh, position, length, options);
  });
  const result = tryImageFile("/input", "/output.ppm", {filesystem: fs, raw, signal: controller.signal}, {format: "ppm"});
  if (phase === "abort" || phase === "error") await expect(result).rejects.toBe(reason);
  else await expect(result).rejects.toMatchObject({code: "EIO"});
  expect(release).toHaveBeenCalledTimes(1);
  expect(publish).not.toHaveBeenCalled();
  read.mockRestore();
  expect(await readFuseFile(fs, "/output.ppm")).toEqual(before);
});
