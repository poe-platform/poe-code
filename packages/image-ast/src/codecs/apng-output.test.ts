import { expect, it } from "vitest";
import { encodeApngFromStorage, encodeApngImage } from "./apng-output.js";
import type { RgbaImage } from "../ast.js";
import { apngSteps } from "./apng-input.js";
import { decodePngImage } from "./png.js";

it("preserves fractional milliseconds and bounds both APNG delay fields", async () => {
  const fractions = [[1, 24], [1, 60], [1001, 30000], [1, 65535], [65535, 65534], [65534, 65535], [1, 25], [1, 8], [0, 1], [65535, 1]];
  const delay = fractions.map(([numerator, denominator]) => numerator! * 1000 / denominator!);
  const data = new Uint8Array(delay.length * 4);
  const image: RgbaImage = { width: 1, height: delay.length, pageHeight: 1, data, delay, loop: 2, format: "png", space: "srgb", channels: 4, depth: "uchar", hasAlpha: true };
  const storage = { allocate() { throw new Error("unexpected allocation"); }, async write() { throw new Error("unexpected write"); }, async read(offset: number, length: number) { return data.slice(offset, offset + length); } };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeApngFromStorage({ ...image, position: 0 }, storage, new AbortController().signal, { format: "apng" })) chunks.push(chunk);
  for (const bytes of [Buffer.from(encodeApngImage(image, { format: "apng" })), Buffer.concat(chunks)]) {
    const actual: number[][] = [];
    for (let offset = 8; offset < bytes.length;) {
      const length = bytes.readUInt32BE(offset);
      if (bytes.toString("ascii", offset + 4, offset + 8) === "fcTL") actual.push([bytes.readUInt16BE(offset + 28), bytes.readUInt16BE(offset + 30)]);
      offset += length + 12;
    }
    expect(actual).toEqual(fractions);
  }
});

it.each([8, 16] as const)("preserves frame sample offsets at depth %s in both encoders", async pngBitDepth => {
  const size = 2051 * 4;
  const data16 = Uint16Array.from({ length: size * 3 }, (_, i) => (i * 1237 + 1234) % 65536);
  const data = Uint8Array.from(data16, value => Math.round(value / 257));
  const image: RgbaImage = { width: 2051, height: 3, pageHeight: 1, data, data16, format: "png", space: "srgb", channels: 4, depth: "ushort", hasAlpha: true };
  const backing = Buffer.concat([Buffer.alloc(14), data, Buffer.alloc(6), new Uint8Array(data16.buffer)]);
  const controller = new AbortController();
  const storage = { allocate() { throw new Error("unexpected allocation"); }, async write() { throw new Error("unexpected write"); }, async read(position: number, length: number) {
    expect(length).toBeLessThanOrEqual(4096);
    return backing.slice(position, position + length);
  } };
  const stored = { ...image, position: 14, storedData16: { position: 20 + data.length, length: data16.length } };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeApngFromStorage(stored, storage, controller.signal, { format: "apng", pngBitDepth })) {
    expect(chunk.length).toBeLessThanOrEqual(4096);
    chunks.push(chunk);
  }
  for (const bytes of [encodeApngImage(image, { format: "apng", pngBitDepth }), Buffer.concat(chunks)]) {
    expect(bytes[24]).toBe(pngBitDepth);
    const steps = apngSteps(bytes.length);
    let next = steps.next(), frame: Uint8Array[] = [];
    while (!next.done) {
      const step = next.value;
      if (step.kind === "read") { next = steps.next(bytes.subarray(step.position, step.position + step.length)); continue; }
      if (step.kind === "chunk") frame.push(step.bytes);
      else {
        const decoded = decodePngImage(Buffer.concat(frame));
        expect(pngBitDepth === 16 ? decoded.data16 : decoded.data).toEqual((pngBitDepth === 16 ? data16 : data).subarray(step.frame.index * size, (step.frame.index + 1) * size));
        frame = [];
      }
      next = steps.next(new Uint8Array());
    }
  }
  const iterator = encodeApngFromStorage(stored, storage, controller.signal, { format: "apng", pngBitDepth });
  await iterator.next(); controller.abort();
  await expect(iterator.next()).rejects.toThrow();
});

it("bounds retained APNG reads and output and honors cancellation", async () => {
  const data = Uint8Array.from({ length: 2051 * 3 * 4 }, (_, i) => (i * 31 + Math.floor(i / 7)) % 256);
  const image: RgbaImage = { width: 2051, height: 3, pageHeight: 1, data, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true, delay: [200, 400, 200], loop: 2 };
  const storage = { allocate() { throw new Error("unexpected allocation"); }, async write() { throw new Error("unexpected write"); }, async read(offset: number, length: number) {
    expect(length).toBeLessThanOrEqual(4096);
    return data.slice(offset, offset + length);
  } };
  const chunks: Uint8Array[] = [];
  const controller = new AbortController();
  for await (const bytes of encodeApngFromStorage({ ...image, position: 0 }, storage, controller.signal, { format: "apng" })) {
    expect(bytes.length).toBeLessThanOrEqual(4096); chunks.push(bytes);
  }
  const result = Buffer.concat(chunks);
  // Chunk boundaries may differ, so compare independently decoded frame pixels via the CLI tests.
  expect(result.subarray(0, 33)).toEqual(Buffer.from(encodeApngImage(image, { format: "apng" }).subarray(0, 33)));
  const iterator = encodeApngFromStorage({ ...image, position: 0 }, storage, controller.signal, { format: "apng" });
  await iterator.next(); controller.abort();
  await expect(iterator.next()).rejects.toThrow();
});
