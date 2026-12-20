import { expect, it } from "vitest";
import type { RgbaImage } from "./ast.js";
import { encodeMngImage, encodeMngFromStorage } from "./codecs/mng.js";
import { decodePngImage } from "./codecs/png.js";

// ImageMagick 7.1.2-35 and 7.1.2-38 retain the initial zero-delay frame
// for 1 centisecond. An explicit zero FRAM delay makes native readers drop it.
it.each([
  { delay: [0, 250, 500], expected: [10, 250, 500], loop: 4 },
  { delay: [0, 250, 500], expected: [10, 250, 500], loop: 0 },
  { delay: [0, 250, 500], expected: [10, 250, 500], loop: 1 },
  { delay: [20, 250, 500], expected: [20, 250, 500], loop: 4 },
  { delay: [500, 0, 0], expected: [500, 0, 0], loop: 4 },
  { delay: [0], expected: [0], loop: 4 }
])("preserves MNG frame visibility, timing and loops: $delay / $loop", async ({ delay, expected, loop }) => {
  const colors = [[0, 0, 255, 255], [0, 255, 0, 255], [255, 0, 0, 255]].slice(0, delay.length);
  const data = Uint8Array.from(colors.flatMap(color => Array.from({ length: 6 }, () => color).flat()));
  const image: RgbaImage = { format: "mng", width: 3, height: delay.length * 2, pageHeight: 2,
    channels: 4, space: "srgb", depth: "uchar", density: 72, hasAlpha: true, delay, loop, data };
  const stored: Uint8Array[] = [];
  for await (const bytes of encodeMngFromStorage({ ...image, position: 0, delay: undefined,
    storedDelay: { length: delay.length, async at(index) { return delay[index]!; } } }, {
    async read(position, length) { return data.slice(position, position + length); },
    allocate() { throw new Error("Unexpected allocation"); },
    async write() { throw new Error("Unexpected write"); }
  }, new AbortController().signal, {})) stored.push(bytes);

  for (const bytes of [encodeMngImage(image, {}), Uint8Array.from(stored.flatMap(chunk => [...chunk])),
    encodeMngImage({ ...image, delay: [999] }, { delay })]) {
    const delays: number[] = [], frames: number[][] = [];
    let png: number[] = [];
    for (let offset = 8; offset < bytes.length;) {
      const length = new DataView(bytes.buffer, bytes.byteOffset + offset).getUint32(0);
      const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
      const control = new DataView(bytes.buffer, bytes.byteOffset + offset + 8, length);
      if (type === "MHDR") expect([control.getUint32(0), control.getUint32(4), control.getUint32(8), control.getUint32(16)]).toEqual([3, 2, 1000, delay.length]);
      if (type === "TERM") {
        expect(control.getUint32(2)).toBe(delay.at(-1));
        expect(control.getUint32(6)).toBe(loop || 0x7fffffff);
      }
      if (type === "FRAM") delays.push(control.getUint32(6));
      if (type === "IHDR") png = [137, 80, 78, 71, 13, 10, 26, 10];
      if (["IHDR", "IDAT", "IEND"].includes(type)) png.push(...bytes.subarray(offset, offset + length + 12));
      if (type === "IEND") frames.push([...decodePngImage(Uint8Array.from(png)).data]);
      offset += length + 12;
    }
    expect(delays).toEqual(expected);
    expect(frames).toEqual(colors.map(color => Array.from({ length: 6 }, () => color).flat()));
  }
});
