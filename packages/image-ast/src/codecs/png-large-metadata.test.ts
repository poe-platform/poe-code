import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { onTestFinished, expect, it, vi } from "vitest";

import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodePngImage, readPngMetadata } from "./png.js";
import { makeChunk } from "./png-chunks.js";
import { decodePngToStorage, readPngMetadataFromSource } from "./png-storage.js";

const native = new Uint8Array(readFileSync(new URL("../fixtures/png-photoshop/native.png", import.meta.url)));
const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQVDIGAACuAGcVHqFfAAAAAElFTkSuQmCC", "base64");
const withChunk = (chunk: Uint8Array) => new Uint8Array(Buffer.concat([pixel.subarray(0, 33), chunk, pixel.subarray(33)]));

function source(bytes: Uint8Array) {
  const borrowed = new Uint8Array(4096);
  return { size: bytes.length, read: vi.fn(async (position: number, length: number) => {
    expect(length).toBeLessThanOrEqual(4096);
    borrowed.fill(0);
    borrowed.set(bytes.subarray(position, position + length));
    return borrowed.subarray(0, length);
  }) };
}

for (const type of ["tEXt", "zTXt", "iTXt", "compressed iTXt"] as const) {
  it.each([4095, 4096, 4097])(`reads ${type} payload of %i bytes with buffered/stored parity`, async length => {
    const compressed = type === "zTXt" || type === "compressed iTXt";
    const header = Buffer.from(type === "tEXt" ? "Comment\0" : type === "zTXt" ? "Comment\0\0" : `Comment\0${compressed ? "\x01" : "\0"}\0\0\0`);
    // A stored DEFLATE block adds 11 bytes, giving exact compressed chunk boundaries.
    const text = "abcdef".repeat(length).slice(0, length - header.length - (compressed ? 11 : 0));
    const payload = Buffer.concat([header, compressed ? deflateSync(text, { level: 0 }) : Buffer.from(text)]);
    expect(payload.length).toBe(length);
    const input = withChunk(makeChunk(type === "compressed iTXt" ? "iTXt" : type, payload));
    const buffered = readPngMetadata(input);
    expect(buffered.properties?.Comment).toBe(text);
    expect(await readPngMetadataFromSource(source(input), new AbortController().signal)).toEqual(buffered);
  });
}

it("reads a large compressed ICC profile through bounded ranges", async () => {
  const icc = new Uint8Array(8192);
  new DataView(icc.buffer).setUint32(0, icc.length);
  icc.set(Buffer.from("acsp"), 36);
  const input = withChunk(makeChunk("iCCP", Buffer.concat([Buffer.from("ICC\0\0"), deflateSync(icc, { level: 0 })])));
  const metadata = await readPngMetadataFromSource(source(input), new AbortController().signal);
  expect(metadata.icc).toEqual(icc);
  expect(metadata).toEqual(readPngMetadata(input));
});

it("preserves Photoshop metadata and pixels when decoding into caller storage", async () => {
  const signal = new AbortController().signal;
  const buffered = readPngMetadata(native);
  expect(buffered.xmp?.length).toBe(6118);
  expect(buffered.photoshop?.length).toBeGreaterThan(2048);
  expect(await readPngMetadataFromSource(source(native), signal)).toEqual(buffered);
  const fixtureFs1 = createMemoryFuseFileSystem();
  onTestFinished(() => fixtureFs1.destroy());
  const storage = new PagedStorage({ fs: fixtureFs1, cwd: "/", env: {}, signal }, 1);
  try {
    const stored = await decodePngToStorage(source(native), storage, signal);
    const decoded = decodePngImage(native);
    expect(stored).toMatchObject({ width: 100, height: 100, xmp: decoded.xmp, exif: decoded.exif, properties: decoded.properties });
    const pixels = new Uint8Array(decoded.data.length);
    for (let offset = 0; offset < pixels.length; offset += 4096) {
      pixels.set(await storage.read(stored.position + offset, Math.min(4096, pixels.length - offset)), offset);
    }
    expect(pixels).toEqual(decoded.data);
  } finally { await storage.close(); }
});

it("skips a large text chunk with a bad CRC", async () => {
  const chunk = makeChunk("tEXt", Buffer.from(`Comment\0${"x".repeat(8192)}`));
  chunk[chunk.length - 1] = chunk[chunk.length - 1]! ^ 1;
  const input = withChunk(chunk);
  const metadata = await readPngMetadataFromSource(source(input), new AbortController().signal);
  expect(metadata.properties?.Comment).toBeUndefined();
  expect(metadata.decodeWarnings).toEqual(["PNG tEXt CRC mismatch"]);
  expect(metadata).toEqual(readPngMetadata(input));
});

it("rejects a truncated large text chunk", async () => {
  const input = withChunk(makeChunk("tEXt", Buffer.from(`Comment\0${"x".repeat(8192)}`))).subarray(0, 100);
  await expect(readPngMetadataFromSource(source(input), new AbortController().signal)).rejects.toThrow("Truncated PNG chunk");
});

it("rejects a short range while assembling a large text chunk", async () => {
  const input = withChunk(makeChunk("tEXt", Buffer.from(`Comment\0${"x".repeat(8192)}`)));
  const reader = source(input);
  const read = reader.read.getMockImplementation()!;
  let starts = 0;
  reader.read.mockImplementation(async (position, length) => {
    const bytes = await read(position, length);
    return position === 41 && length === 4096 && ++starts === 2 ? bytes.subarray(1) : bytes;
  });
  await expect(readPngMetadataFromSource(reader, new AbortController().signal)).rejects.toThrow("Truncated PNG data");
  expect(starts).toBe(2);
});

it("preserves cancellation during large text assembly", async () => {
  const input = withChunk(makeChunk("tEXt", Buffer.from(`Comment\0${"x".repeat(8192)}`)));
  const reader = source(input), controller = new AbortController();
  const read = reader.read.getMockImplementation()!;
  let starts = 0;
  const reason = new Error("stopped during text assembly");
  reader.read.mockImplementation(async (position, length) => {
    const bytes = await read(position, length);
    if (position === 41 && length === 4096 && ++starts === 2) controller.abort(reason);
    return bytes;
  });
  await expect(readPngMetadataFromSource(reader, controller.signal)).rejects.toBe(reason);
});

it("retains the decompressed text limit", async () => {
  const input = withChunk(makeChunk("zTXt", Buffer.concat([Buffer.from("Comment\0\0"), deflateSync(Buffer.alloc(16 * 1024 * 1024 + 1, 120))])));
  expect(() => readPngMetadata(input)).toThrow("PNG text exceeds 16 MiB");
  await expect(readPngMetadataFromSource(source(input), new AbortController().signal)).rejects.toThrow("PNG text exceeds 16 MiB");
});
