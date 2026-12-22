import { expect, it, vi } from "vitest";
import { decodeImage, encodeImage } from "../index.js";
import { encodePcxFromStorage } from "./pcx-output.js";
import fixture from "../fixtures/pcx-indexed.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: magick /in.ppm -type Palette /out.pcx.
const reference = Buffer.from(fixture.pcx, "hex");
const input = decodeImage(Buffer.concat([Buffer.from("P6\n65 2\n255\n"), Buffer.from(fixture.rgb, "hex")]));

it("writes the recorded indexed PCX header and exact pixels", () => {
  const bytes = encodeImage({ ...input, isPalette: true }, { format: "pcx" }).data;
  expect(bytes.subarray(0, 16)).toEqual(new Uint8Array(reference.subarray(0, 16)));
  expect(bytes[65]).toBe(reference[65]);
  expect(bytes[bytes.length - 769]).toBe(12);
  expect(decodeImage(bytes).data).toEqual(input.data);
  expect(decodeImage(reference).data).toEqual(input.data);
});

it("bounds indexed reads and output with all byte indices, long runs and odd wide rows", async () => {
  const width = 3001, height = 2;
  const data = Uint8Array.from(Array.from({ length: width * height }, (_, i) => [i % width < 300 ? 0 : i % 256, 17, 23, 255]).flat());
  const image = { ...input, width, height, data, isPalette: true };
  const sync = encodeImage(image, { format: "pcx" }).data;
  expect(sync[3]).toBe(8);
  expect(sync[65]).toBe(1);
  const scratch = new Uint8Array(4096), chunks: Uint8Array[] = [];
  const read = vi.fn(async (position: number, length: number) => {
    expect(length).toBeLessThanOrEqual(4096);
    scratch.fill(0); scratch.set(data.subarray(position - 17, position - 17 + length));
    return scratch.subarray(0, length);
  });
  for await (const chunk of encodePcxFromStorage({ ...image, position: 17 }, {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); }, read
  }, new AbortController().signal, {})) {
    expect(chunk.length).toBeLessThanOrEqual(4096);
    chunks.push(chunk);
  }
  expect(new Uint8Array(Buffer.concat(chunks))).toEqual(sync);
  expect(decodeImage(sync).data).toEqual(data);
  expect(read).toHaveBeenCalledTimes(12); // One palette pass and one index pass.
});

it("preserves RGB and alpha when a palette cannot represent the image", () => {
  for (const [isPalette, hasAlpha, width] of [[false, false, 25], [true, true, 25], [true, false, 257]] as const) {
    const data = Uint8Array.from(Array.from({ length: width }, (_, i) => [i % 256, Math.floor(i / 256), 23, hasAlpha ? 127 : 255]).flat());
    const bytes = encodeImage({ ...input, width, height: 1, data, isPalette, hasAlpha }, { format: "pcx" }).data;
    expect(bytes[65]).toBe(hasAlpha ? 4 : 3);
    expect(decodeImage(bytes).data).toEqual(data);
  }
});

it("propagates errors and cancellation during palette discovery before emitting output", async () => {
  const controller = new AbortController(), reason = new Error("cancel palette");
  const image = { ...input, isPalette: true, position: 0 };
  const storage = { allocate: () => 0, async write() {}, read: vi.fn(async () => new Uint8Array(1)) };
  await expect(encodePcxFromStorage(image, storage, controller.signal, {}).next()).rejects.toThrow("Truncated PCX pixel storage");
  storage.read.mockRejectedValueOnce(reason);
  await expect(encodePcxFromStorage(image, storage, controller.signal, {}).next()).rejects.toBe(reason);
  storage.read.mockImplementationOnce(async () => { controller.abort(reason); return input.data.subarray(0, 260); });
  await expect(encodePcxFromStorage(image, storage, controller.signal, {}).next()).rejects.toBe(reason);
  storage.read.mockClear();
  await expect(encodePcxFromStorage(image, storage, controller.signal, {}).next()).rejects.toBe(reason);
  expect(storage.read).not.toHaveBeenCalled();
});
