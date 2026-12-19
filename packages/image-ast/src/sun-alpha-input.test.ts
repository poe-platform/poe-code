import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";

// Recorded with @imagemagick/magick-wasm 0.0.47 (7.1.2-37 Q8), SUN -> RGBA.
const input = Buffer.from("59a66a95000000030000000200000020000000180000000300000000000000000012345601789abc7fdef01280010203fe456789ffabcdef", "hex");
const expected = Buffer.from("12345600789abc01def0127f01020380456789feabcdefff", "hex");
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

it("reads type-3 ARGB samples without swapping colors or inverting alpha", async () => {
  expect(decodeImage(input).data).toEqual(new Uint8Array(expected));
  const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
  const signal = new AbortController().signal;
  const storage = new PagedStorage({ fs: filesystem, cwd: "/", env: {}, signal });
  try {
    const image = await decodeImageToStorage(source(input), storage, signal);
    expect(await storage.read(image.position, expected.length)).toEqual(new Uint8Array(expected));
  } finally { await storage.close(); }
});

it("reports alpha metadata without reading the raster", async () => {
  const bytes = Buffer.alloc(32 + 64 * 64 * 4); input.copy(bytes, 0, 0, 32);
  bytes.writeUInt32BE(64, 4); bytes.writeUInt32BE(64, 8); bytes.writeUInt32BE(bytes.length - 32, 16);
  const retained = source(bytes), metadata = readImageMetadata(bytes);
  expect(metadata).toMatchObject({ format: "sun", width: 64, height: 64, channels: 4, hasAlpha: true, bitsPerSample: 8 });
  expect(await readImageMetadataFromSource(retained, new AbortController().signal)).toEqual(metadata);
  expect(retained.read.mock.calls.every(([position, length]) => position === 0 && length <= 138)).toBe(true);
});

it("checks decoded storage and input limits before reading pixels", async () => {
  const retained = source(input), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => { throw new Error("storage quota"); }), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  expect(() => decodeImage(input, { limitInputPixels: 5 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(retained, storage, signal, { limitInputPixels: 5 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  await expect(decodeImageToStorage(retained, storage, signal)).rejects.toThrow("storage quota");
  expect(storage.allocate).toHaveBeenCalledWith(24);
  expect(retained.read.mock.calls.every(([position]) => position === 0)).toBe(true);
  expect(storage.write).not.toHaveBeenCalled();
});

it("bounds wide ARGB rows and cancels between chunks", async () => {
  const width = 2051, bytes = Buffer.alloc(32 + width * 4 * 2);
  input.copy(bytes, 0, 0, 32); bytes.writeUInt32BE(width, 4); bytes.writeUInt32BE(bytes.length - 32, 16);
  for (let i = 32; i < bytes.length; i++) bytes[i] = i % 256;
  const retained = source(bytes), controller = new AbortController(), data = new Uint8Array(width * 4 * 2);
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => new Uint8Array()), write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }) };
  await decodeImageToStorage(retained, storage, controller.signal);
  expect(data).toEqual(decodeImage(bytes).data);
  expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
  expect(Math.max(...storage.write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
  storage.write.mockClear();
  storage.write.mockImplementation(async () => { controller.abort(new Error("cancelled")); });
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("cancelled");
  expect(storage.write).toHaveBeenCalledTimes(1);
});

it("rejects truncated ARGB payloads in buffered and retained input", async () => {
  const bytes = input.subarray(0, -1);
  expect(() => decodeImage(bytes)).toThrow("Truncated SUN");
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  await expect(decodeImageToStorage(source(bytes), storage, new AbortController().signal)).rejects.toThrow("Truncated SUN");
  expect(storage.allocate).not.toHaveBeenCalled();
});
