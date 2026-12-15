import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import sharp from "./index.js";
import { expect, it, onTestFinished, vi } from "vitest";
import { readWebpMetadataFromSource } from "./codecs/webp-input-storage.js";
import { webpFrameSteps } from "./codecs/webp-frame.js";

const pair = Buffer.from("UklGRoQAAABXRUJQVlA4WAoAAAACAAAAAQAAAAAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAAEAAAAAAEYAAAJWUDhMDwAAAC8BAAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAEAAAAAAIIAAAJWUDhMDwAAAC8BAAAABxDR//4HIqL/AQA=", "base64");
function fixture() {
  // Odd-sized unrelated RIFF chunks require padding before the next ANMF.
  const padding = Buffer.from([74, 85, 78, 75, 1, 0, 0, 0, 42, 0]);
  const bytes = Buffer.concat([pair.subarray(0, 44), ...Array.from({ length: 600 }, (_, i) =>
    Buffer.concat([padding, pair.subarray(44 + i % 2 * 48, 92 + i % 2 * 48)]))]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  const memory = new Uint8Array(16384);
  let end = 0;
  return {
    source: { size: bytes.length, read: vi.fn(async (at: number, length: number) => bytes.subarray(at, at + length)) },
    storage: {
      allocate: vi.fn((length: number) => { const at = end; end += length; if (end > memory.length) throw new Error("memory limit"); return at; }),
      read: vi.fn(async (at: number, length: number) => memory.subarray(at, at + length)),
      write: vi.fn(async (at: number, bytes: Uint8Array) => { memory.set(bytes, at); })
    }
  };
}

it("retains accounted WebP positions across backing segments and arbitrary selections", async () => {
  const { source, storage } = fixture(), signal = new AbortController().signal;
  const metadata = await readWebpMetadataFromSource(source, signal, storage);
  expect(metadata.storedWebpFramePosition?.length).toBe(600);
  expect(storage.allocate.mock.calls).toEqual([[4096], [8192]]);
  for (const page of [599, 0, 512, 511, 42, 599, 3, 2, 1]) {
    const locate = async (position?: number) => {
      const steps = webpFrameSteps(source.size, page, position);
      let next = steps.next();
      while (!next.done) next = steps.next(await source.read(next.value.position, next.value.length));
      return next.value;
    };
    const expected = await locate();
    source.read.mockClear();
    expect(await locate(await metadata.storedWebpFramePosition!.at(page))).toEqual(expected);
    expect(source.read).toHaveBeenCalledTimes(2);
  }
  for (const page of [-1, 600, 0.5, NaN]) await expect(metadata.storedWebpFramePosition!.at(page)).rejects.toThrow("out of range");
});

it("charges frame positions to caller storage and propagates admission failure", async () => {
  const { source, storage } = fixture(), reason = new Error("memory limit");
  storage.allocate.mockImplementation(() => { throw reason; });
  await expect(readWebpMetadataFromSource(source, new AbortController().signal, storage)).rejects.toBe(reason);
  expect(storage.write).not.toHaveBeenCalled();
});

it("honors cancellation when accessing retained positions", async () => {
  const { source, storage } = fixture(), controller = new AbortController(), reason = new Error("cancelled");
  const metadata = await readWebpMetadataFromSource(source, controller.signal, storage);
  controller.abort(reason);
  await expect(metadata.storedWebpFramePosition!.at(0)).rejects.toBe(reason);
  expect(storage.read).not.toHaveBeenCalled();
});

it("keeps retained frame positions out of materialized metadata", async () => {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  expect(await sharp(pair, { filesystem }).metadata()).toEqual(sharp(pair).metadataSync());
});
