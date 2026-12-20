import { createRequire } from "node:module";
import { expect, it } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodePngImage, encodePngImage } from "./png.js";
import { encodePngFromStorage } from "./png-storage.js";

const sharp = createRequire(import.meta.url)("sharp") as typeof import("sharp");
for (const retained of [false, true])
it.each([
  { name: "one bit", samples: [[255, 0], [0, 255]], depth: 1, key: 1 },
  { name: "two bits", samples: [[85, 255], [170, 0]], depth: 2, key: 2 },
  { name: "four bits", samples: [[17, 255], [34, 0]], depth: 4, key: 2 },
  { name: "eight bits", samples: [[18, 255], [35, 0]], depth: 8, key: 35 },
  { name: "sixteen bits", samples: [[12345, 65535], [23456, 0]], depth: 16, key: 23456, precision: 16 },
  { name: "sixteen-bit partial alpha", samples: [[12345, 1], [23456, 0]], depth: 16, precision: 16 },
  { name: "partial alpha", samples: [[85, 128], [170, 0]], depth: 8 },
  { name: "opaque collision before key", samples: [[170, 255], [170, 0]], depth: 8 },
  { name: "opaque collision after key", samples: [[170, 0], [170, 255]], depth: 8 },
  { name: "two transparent grays", samples: [[85, 0], [170, 0]], depth: 8 },
  { name: "explicit alpha", samples: [[85, 255], [170, 0]], depth: 8, options: { pngColorType: 4 as const } },
  { name: "excluded key", samples: [[85, 255], [170, 0]], depth: 8, options: { pngExcludeChunks: ["tRNS"] } },
])(`automatic gray key: $name (retained=${retained})`, async ({ samples, depth, key, options, precision }) => {
  // Put the second sample in a later storage window to catch cross-window collisions.
  const width = 1031;
  const values = Array.from({ length: width * 4 }, (_, i) => {
    const [gray, alpha] = samples[Math.floor(i / 4) === width - 1 ? 1 : 0]!;
    return (i % 4 === 3 ? alpha : gray)!;
  });
  const data16 = precision === 16 ? Uint16Array.from(values) : undefined;
  const data = Uint8Array.from(values, value => data16 ? Math.round(value / 257) : value);
  const image: RgbaImage = { width, height: 1, data, data16, format: "png", space: "b-w", channels: 2, depth: data16 ? "ushort" : "uchar", hasAlpha: true };
  const stored = data16 ? new Uint8Array(data16.buffer) : data;
  const chunks: Uint8Array[] = [];
  if (retained) {
    const page = new Uint8Array(4096);
    const storage = {
      allocate() { throw new Error("Encoding must not allocate storage"); },
      async write() { throw new Error("Encoding must not modify storage"); },
      async read(offset: number, length: number) {
        expect(length).toBeLessThanOrEqual(page.length);
        page.set(stored.subarray(offset, offset + length));
        return page.subarray(0, length);
      }
    };
    for await (const chunk of encodePngFromStorage({ ...image, position: 0, ...(data16 ? { storedData16: { position: 0, length: data16.length } } : {}) }, storage, new AbortController().signal, options)) chunks.push(chunk);
  } else chunks.push(encodePngImage(image, options));
  const output = Buffer.concat(chunks);
  expect([...output.subarray(24, 26)]).toEqual([depth, key === undefined ? 4 : 0]);
  const keys: number[] = [];
  for (let offset = 8; offset < output.length; offset += output.readUInt32BE(offset) + 12) {
    if (output.toString("ascii", offset + 4, offset + 8) === "tRNS") keys.push(output.readUInt16BE(offset + 8));
  }
  expect(keys).toEqual(key === undefined ? [] : [key]);
  if (data16) expect(decodePngImage(output).data16).toEqual(data16);
  else expect(await sharp(output).ensureAlpha().raw().toBuffer()).toEqual(Buffer.from(data));
});
