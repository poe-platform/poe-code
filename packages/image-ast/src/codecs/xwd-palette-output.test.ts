import { expect, it } from "vitest";
import type { RgbaImage } from "../ast.js";
import { encodeXwdImage, encodeXwdFromStorage } from "./xwd-output.js";

// ImageMagick 7.1.2-35 Q16-HDRI: 3x2 PAM -type Palette -depth 16 -endian MSB rgba:-.
// Its XWD output independently decodes to these same full-precision samples.
const references = {
  gray: "120012001200ffff400140014001ffff810281028102ffffc903c903c903ffff000400040004ffffff05ff05ff05ffff",
  rgb: "120640078108ffffff0300040005ffff0006ff070008ffff0009000aff0bffff120640078108ffffff0fff10ff11ffff",
  rgba: "120040018102ffff120040018102ffff0008ff09000affff000c000dff0effff121040118112ffffff14ff15ff16ffff"
};

function readIndexed(bytes: Uint8Array): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const field = (index: number) => view.getUint32(index * 4);
  const width = field(4), height = field(5), colors = field(19), start = field(0);
  expect([field(1), field(2), field(3), field(8), field(10), field(11), field(12), field(13)])
    .toEqual([7, 2, 8, 8, 8, 8, width, 3]);
  expect([field(14), field(15), field(16), field(18)]).toEqual([0, 0, 0, colors]);
  expect(colors).toBeGreaterThan(0);
  expect(colors).toBeLessThanOrEqual(256);
  const palette = new Map<number, number[]>();
  for (let i = 0; i < colors; i++) {
    const offset = start + i * 12;
    expect(bytes[offset + 10]).toBe(7);
    palette.set(view.getUint32(offset), [view.getUint16(offset + 4), view.getUint16(offset + 6), view.getUint16(offset + 8), 65535]);
  }
  expect(bytes.length).toBe(start + colors * 12 + width * height);
  return Array.from(bytes.subarray(start + colors * 12)).flatMap(index => palette.get(index)!);
}

async function encode(image: RgbaImage, retained: boolean): Promise<Uint8Array> {
  if (!retained) return encodeXwdImage(image);
  const bytes = Buffer.concat([new Uint8Array(32), image.data, ...(image.data16 ? [new Uint8Array(image.data16.buffer)] : []), ...(image.evaluateSamples ? [new Uint8Array(image.evaluateSamples.buffer)] : [])]);
  const storage = {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read(position: number, length: number) {
      expect(length).toBeLessThanOrEqual(4096);
      return bytes.subarray(position, position + length);
    }
  };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeXwdFromStorage({ ...image, position: 32,
    ...(image.data16 ? { storedData16: { position: 32 + image.data.length, length: image.data16.length } } : {}),
    ...(image.evaluateSamples ? { storedEvaluateSamples: 32 + image.data.length + (image.data16?.byteLength ?? 0) } : {})
  }, storage, new AbortController().signal)) chunks.push(chunk);
  return new Uint8Array(Buffer.concat(chunks));
}

for (const retained of [false, true]) {
  for (const [name, hex] of Object.entries(references)) for (const working of [false, true]) {
    it(`preserves recorded ${name} palette samples, retained=${retained}, working=${working}`, async () => {
      const source = Buffer.from(hex, "hex");
      const data16 = Uint16Array.from({ length: source.length / 2 }, (_, i) => source.readUInt16BE(i * 2));
      const image: RgbaImage = { width: 3, height: 2, data: Uint8Array.from(data16, v => Math.round(v / 257)),
        data16: working ? Uint16Array.from(data16, v => Math.round(v / 257) * 257) : data16,
        ...(working ? { evaluateSamples: Float64Array.from(data16, v => v / 257) } : {}),
        format: "pam", isPalette: true, space: "srgb", channels: 4, hasAlpha: true, depth: "ushort", density: 72 };
      expect(readIndexed(await encode(image, retained))).toEqual(Array.from(data16));
    });
  }
  for (const highDepth of [false, true]) {
    it(`keeps 256 distinct colors across chunks and falls back above the limit, retained=${retained}, highDepth=${highDepth}`, async () => {
      for (const count of [256, 257]) {
        const width = 1025, height = 3;
        const samples = Uint16Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 65535
          : i % 4 === 0 ? (Math.floor(i / 4) % count) * (highDepth ? 1 : 257)
          : i % 4 === 1 && Math.floor(i / 4) % count === 256 ? 257 : 0);
        const data = Uint8Array.from(samples, value => Math.round(value / 257));
        const image: RgbaImage = { width, height, data, ...(highDepth ? { data16: samples } : {}), format: "raw", isPalette: true,
          space: "srgb", channels: 4, hasAlpha: true, depth: highDepth ? "ushort" : "uchar", density: 72 };
        const bytes = await encode(image, retained);
        if (count === 256) expect(readIndexed(bytes)).toEqual(Array.from(samples));
        else expect(bytes).toEqual(encodeXwdImage({ ...image, isPalette: false }));
      }
    });
  }
}

it("rejects truncated 16-bit palette storage and preserves cancellation during reads", async () => {
  const image = { width: 1, height: 1, position: 0, storedData16: { position: 4, length: 4 }, isPalette: true,
    format: "raw" as const, space: "srgb" as const, channels: 4 as const, hasAlpha: true, depth: "ushort" as const, density: 72 };
  const controller = new AbortController(), failure = new Error("cancelled");
  const storage = {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read() { return new Uint8Array(7); }
  };
  await expect(encodeXwdFromStorage(image, storage, controller.signal).next()).rejects.toThrow("Truncated XWD pixel storage");
  storage.read = async () => { controller.abort(failure); return new Uint8Array(8); };
  await expect(encodeXwdFromStorage(image, storage, controller.signal).next()).rejects.toBe(failure);
});
