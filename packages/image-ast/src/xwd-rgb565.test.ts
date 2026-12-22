import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, vi } from "vitest";

import { decodeImage, decodeImageToStorage } from "./index.js";
import fixtures from "./fixtures/xwd-rgb565.json" with { type: "json" };

it.each(fixtures.cases)("preserves native Q16 samples and padded rows for $name", async ({ inputHex, rgba16 }) => {
  const bytes = Buffer.from(inputHex, "hex"), expected = Buffer.from(rgba16, "hex");
  const samples = Uint16Array.from({ length: expected.length / 2 }, (_, i) => expected.readUInt16BE(i * 2));
  const image = decodeImage(bytes);
  expect(image).toMatchObject({ width: 3, height: 2, channels: 3, hasAlpha: false });
  expect(image.data16 ?? Uint16Array.from(image.data, value => value * 257)).toEqual(samples);
  expect(image.data).toEqual(Uint8Array.from(samples, value => Math.round(value / 257)));

  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
  try {
    const stored = await decodeImageToStorage({ size: bytes.length, read: async (position, length) => bytes.subarray(position, position + length) }, storage, signal);
    expect(await storage.read(stored.position, image.data.length)).toEqual(image.data);
    const retained = stored.storedData16;
    const retainedSamples = retained
      ? new Uint16Array((await storage.read(retained.position, retained.length * 2)).slice().buffer)
      : Uint16Array.from(await storage.read(stored.position, image.data.length), value => value * 257);
    expect(retainedSamples).toEqual(samples);
  } finally { await storage.close(); await fs.destroy(); }
});

it("bounds RGB565 retained reads and writes across padded wide rows", async () => {
  const width = 2051, stride = width * 2 + 2;
  const fixture = Buffer.from(fixtures.cases.find(({ name }) => name === "input-rgb565-1")!.inputHex, "hex");
  const bytes = new Uint8Array(105 + stride * 2);
  bytes.set(fixture.subarray(0, 105));
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width); view.setUint32(48, stride);
  for (let y = 0; y < 2; y++) for (let x = 0; x < width; x++) view.setUint16(105 + y * stride + x * 2, y ? 0xffff : 0x8410);
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
  const write = vi.spyOn(storage, "write"), lengths: number[] = [];
  try {
    const stored = await decodeImageToStorage({ size: bytes.length, read: async (position, length) => {
      lengths.push(length);
      return bytes.subarray(position, position + length);
    } }, storage, signal);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(4096);
    expect(Math.max(...write.mock.calls.map(([, data]) => data.length))).toBeLessThanOrEqual(4096);
    for (const pixel of [0, 511, 512, width - 1, width, width * 2 - 1]) {
      const high = await storage.read(stored.storedData16!.position + pixel * 8, 8);
      expect(Array.from(new Uint16Array(high.slice().buffer))).toEqual(pixel < width ? [0x8420, 0x8207, 0x8420, 0xffff] : [65535, 65535, 65535, 65535]);
    }
  } finally { await storage.close(); await fs.destroy(); }
});

it.each([[48, 5], [56, 0x10000], [56, 0x07e0], [60, 0x07a0]])("rejects malformed RGB565 field %i=%i", async (offset, value) => {
  const bytes = Buffer.from(fixtures.cases.find(({ name }) => name === "input-rgb565-0")!.inputHex, "hex");
  bytes.writeUInt32BE(value, offset);
  expect(() => decodeImage(bytes)).toThrow(/XWD/);
});
