import { expect, it, vi } from "vitest";
import { decodeImage, encodeImage } from "../index.js";
import { encodePcxFromStorage } from "./pcx-output.js";
import { decodePcxToStorage } from "./pcx-input.js";
import fixture from "../fixtures/pcx-planar.json" with { type: "json" };

const input = decodeImage(Buffer.from(fixture.ppm, "hex"));
const reference = Buffer.from(fixture.pcx, "hex");

it("writes the recorded four-color representation and exact pixels", () => {
  const bytes = encodeImage({ ...input, isPalette: true }, { format: "pcx" }).data;
  expect(bytes.subarray(0, 16)).toEqual(new Uint8Array(reference.subarray(0, 16)));
  expect(bytes[65]).toBe(reference[65]);
  expect(decodeImage(bytes).data).toEqual(input.data);
});

it("reads the recorded four-plane palette without treating it as alpha", async () => {
  expect(decodeImage(reference)).toMatchObject({ data: input.data, channels: 3, hasAlpha: false });
  const data = new Uint8Array(input.data.length);
  const stored = await decodePcxToStorage({ size: reference.length, async read(offset, length) { return reference.subarray(offset, offset + length); } }, {
    allocate: () => 17, async read() { throw new Error("unexpected read"); },
    async write(offset, bytes) { data.set(bytes, offset - 17); }
  }, new AbortController().signal);
  expect(stored).toMatchObject({ channels: 3, hasAlpha: false, position: 17 });
  expect(data).toEqual(input.data);
  expect(() => decodeImage(reference, { limitInputPixels: 13 })).toThrow();
});

for (const width of [7, 8, 65, 1023, 1024, 1025, 3001]) {
  it(`packs all four index bits high-bit first with bounded reads at width ${width}`, async () => {
    const data = Uint8Array.from(Array.from({ length: width * 2 }, (_, i) => [i % 16 * 16, i % 16, 23, 255]).flat());
    const frame = { ...input, width, height: 2, data, isPalette: true };
    const bytes = encodeImage(frame, { format: "pcx" }).data;
    expect([bytes[3], bytes[65]]).toEqual([1, 4]);
    expect(decodeImage(bytes).data).toEqual(data);
    const scratch = new Uint8Array(4096), chunks: Uint8Array[] = [];
    for await (const chunk of encodePcxFromStorage({ ...frame, position: 17 }, {
      allocate() { throw new Error("unexpected allocation"); }, async write() { throw new Error("unexpected write"); },
      async read(offset, length) {
        expect(length).toBeLessThanOrEqual(4096);
        scratch.set(data.subarray(offset - 17, offset - 17 + length));
        return scratch.subarray(0, length);
      }
    }, new AbortController().signal, {})) {
      expect(chunk.length).toBeLessThanOrEqual(4096);
      chunks.push(chunk);
    }
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(bytes);
  });
}

it("cancels palette discovery before publishing a header and checks short reads", async () => {
  const controller = new AbortController(), reason = new Error("cancel planar palette");
  const frame = { ...input, isPalette: true, position: 0 };
  const read = vi.fn(async () => new Uint8Array(1));
  const storage = { allocate: () => 0, async write() {}, read };
  await expect(encodePcxFromStorage(frame, storage, controller.signal, {}).next()).rejects.toThrow("Truncated PCX pixel storage");
  read.mockImplementationOnce(async () => { controller.abort(reason); return input.data.subarray(0, input.width * 4); });
  await expect(encodePcxFromStorage(frame, storage, controller.signal, {}).next()).rejects.toBe(reason);
  read.mockClear();
  await expect(encodePcxFromStorage(frame, storage, controller.signal, {}).next()).rejects.toBe(reason);
  expect(read).not.toHaveBeenCalled();
});
