import { expect, it, vi } from "vitest";
import sharp, { decodeImage, encodeImage, encodeStoredImage } from "../index.js";
import fixture from "../fixtures/pcx-write-origin.json" with { type: "json" };
import type { ImageByteStorage } from "./png-storage.js";

const input = decodeImage(Buffer.from(fixture.ppm, "hex"));
const native = Buffer.from(fixture.pcx, "hex");

it.each([[7, 9], [-7, 9], [7, -9], [0, 0], [65529, 65534]])("writes PCX bounds for page offset %s,%s without resizing pixels", async (x, y) => {
  const image = { ...input, virtualCanvas: { width: 200, height: 100, x, y } };
  const expected = Buffer.from(native);
  expected.writeUInt16LE(Math.max(0, x), 4);
  expected.writeUInt16LE(Math.max(0, y), 6);
  expected.writeUInt16LE(Math.max(0, x) + 6, 8);
  expected.writeUInt16LE(Math.max(0, y) + 1, 10);
  const sync = encodeImage(image, { format: "pcx" }).data;
  expect(Buffer.from(sync.subarray(0, 16))).toEqual(expected.subarray(0, 16));
  expect(sync[65]).toBe(3);
  expect(decodeImage(sync)).toMatchObject({ width: 7, height: 2, data: input.data });
  expect(decodeImage(expected).data).toEqual(input.data);
  expect(await sharp(expected).toFormat("pcx").toBuffer()).toEqual(sync);
  const storage: ImageByteStorage = {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read(position, length) {
      expect(length).toBeLessThanOrEqual(4096);
      return input.data.subarray(position - 31, position - 31 + length);
    }
  };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeStoredImage({ ...image, position: 31 }, storage, new AbortController().signal, { format: "pcx" })) {
    expect(chunk.length).toBeLessThanOrEqual(4096);
    chunks.push(chunk);
  }
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(sync));
});

it.each([[65530, 0], [0, 65535]])("rejects PCX bounds that would wrap at offset %s,%s", async (x, y) => {
  const image = { ...input, virtualCanvas: { width: 200, height: 100, x, y } };
  expect(() => encodeImage(image, { format: "pcx" })).toThrow("Invalid PCX page bounds");
  const read = vi.fn(), storage: ImageByteStorage = { read, allocate: () => 0, async write() {} };
  await expect(encodeStoredImage({ ...image, position: 0 }, storage, new AbortController().signal, { format: "pcx" }).next()).rejects.toThrow("Invalid PCX page bounds");
  expect(read).not.toHaveBeenCalled();
});

it("honors storage limits and cancellation with a PCX page offset", async () => {
  const image = { ...input, position: 0, virtualCanvas: { width: 200, height: 100, x: 7, y: 9 } };
  const read = vi.fn(async () => input.data);
  const storage: ImageByteStorage = { read, allocate: () => 0, async write() {} };
  const limit = new Error("caller storage limit"), controller = new AbortController();
  read.mockRejectedValueOnce(limit);
  const failed = encodeStoredImage(image, storage, controller.signal, { format: "pcx" });
  await expect(async () => { for await (const chunk of failed) void chunk; }).rejects.toBe(limit);
  const cancelled = new Error("cancel PCX write");
  read.mockImplementationOnce(async () => { controller.abort(cancelled); return input.data; });
  const stream = encodeStoredImage(image, storage, controller.signal, { format: "pcx" });
  await expect(async () => { for await (const chunk of stream) void chunk; }).rejects.toBe(cancelled);
  read.mockClear();
  await expect(encodeStoredImage(image, storage, controller.signal, { format: "pcx" }).next()).rejects.toBe(cancelled);
  expect(read).not.toHaveBeenCalled();
});
