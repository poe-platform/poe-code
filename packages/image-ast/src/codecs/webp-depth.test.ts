import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { encodeWebpImage } from "./webp.js";
import { encodeWebpFromStorage } from "./webp-storage.js";

for (const retained of [false, true])
for (const lossless of [false, true])
for (const animated of [false, true])
it(`rounds high-depth RGBA for WebP (retained=${retained}, lossless=${lossless}, animated=${animated})`, async () => {
  const data16 = Uint16Array.from({ length: 64 * 32 * 4 }, (_, i) => (i * 129) % 65536);
  const data = Uint8Array.from(data16, value => value >>> 8);
  const image: RgbaImage = { width: 64, height: 32, data, data16, format: "png", space: "srgb", channels: 4, hasAlpha: true, depth: "ushort", density: 72 };
  const options = { lossless, ...(animated ? { pageHeight: 16, delay: [10, 20], loop: 2 } : {}) };
  const expected = encodeWebpImage({ ...image, data16: undefined, data: Uint8Array.from(data16, value => Math.round(value / 257)) }, options);
  const chunks: Uint8Array[] = [];
  if (retained) {
    const backing = Buffer.concat([data, new Uint8Array(data16.buffer)]);
    const read = vi.fn(async (offset: number, length: number) => backing.subarray(offset, offset + length));
    for await (const chunk of encodeWebpFromStorage({ ...image, position: 0, storedData16: { position: data.length, length: data16.length } }, { allocate() { return 0; }, async write() {}, read }, new AbortController().signal, options)) chunks.push(chunk);
    expect(read.mock.calls.every(([, length]) => length <= 8192)).toBe(true);
  } else chunks.push(encodeWebpImage(image, options));
  expect(Buffer.concat(chunks).equals(Buffer.from(expected))).toBe(true);
  expect(data).toEqual(Uint8Array.from(data16, value => value >>> 8));
});
