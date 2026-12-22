import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it } from "vitest";

import { decodeImage, decodeImageToStorage } from "./index.js";
import { BmpRle } from "./codecs/bmp-rle.js";
import fixtures from "./fixtures/bmp-rle-alignment.json" with { type: "json" };

it.each(fixtures.cases)("decodes native row alignment and controls: $name", async ({ inputHex, width, height, rgba16 }) => {
  const bytes = Buffer.from(inputHex, "hex"), expected = Buffer.from(rgba16, "hex");
  const samples = Uint16Array.from({ length: expected.length / 2 }, (_, i) => expected.readUInt16BE(i * 2));
  const image = decodeImage(bytes);
  expect(image).toMatchObject({ width, height });
  expect(image.data).toHaveLength(width * height * 4);
  expect(Uint16Array.from(image.data, value => value * 257)).toEqual(samples);

  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
  try {
    const stored = await decodeImageToStorage({ size: bytes.length, read: async (position, length) => bytes.subarray(position, position + length) }, storage, signal);
    expect(stored).toMatchObject({ width, height });
    expect(await storage.read(stored.position, width * height * 4)).toEqual(image.data);
  } finally { await storage.close(); await fs.destroy(); }
});

it.each([1, 2, 3])("discards alignment within encoded and literal runs for width %i", width => {
  for (const packet of [Uint8Array.of(4, 0), Uint8Array.of(0, 4, 0, 0, 0, 0)]) {
    const decoder = new BmpRle(width, 2, 8, false);
    expect(decoder.packet(packet)).toEqual({ x: 0, y: 1, indices: new Uint8Array(width) });
    decoder.packet(Uint8Array.of(0, 0));
    expect(decoder.packet(Uint8Array.of(width, 1))).toEqual({ x: 0, y: 0, indices: new Uint8Array(width).fill(1) });
    decoder.packet(Uint8Array.of(0, 1));
    expect(decoder.done).toBe(true);
  }
});
