import { expect, it, vi } from "vitest";
import { decodeFitsImage, decodeFitsToStorage, readFitsFromSource, readFitsHeader } from "./fits-input.js";

function fits(bitpix: number, samples: number[], extra: Record<string, string | number> = {}) {
  const cards: Record<string, string | number> = { SIMPLE: "T", BITPIX: bitpix, NAXIS: 2, NAXIS1: 3, NAXIS2: 2, ...extra };
  const bytes = new Uint8Array(2880 + Math.ceil(samples.length * Math.abs(bitpix) / 8 / 2880) * 2880);
  bytes.set(new TextEncoder().encode((Object.entries(cards).map(([key, value]) => `${key.padEnd(8)}= ${String(value).padStart(20)}`.padEnd(80)).join("") + "END".padEnd(80)).padEnd(2880)));
  const view = new DataView(bytes.buffer);
  samples.forEach((value, index) => {
    const at = 2880 + index * Math.abs(bitpix) / 8;
    if (bitpix === 8) view.setUint8(at, value);
    else if (bitpix === 16) view.setInt16(at, value);
    else if (bitpix === 32) view.setInt32(at, value);
    else if (bitpix === 64) view.setBigInt64(at, BigInt(value));
    else if (bitpix === -32) view.setFloat32(at, value);
    else view.setFloat64(at, value);
  });
  return bytes;
}

function retained(bytes: Uint8Array) {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const source = { size: bytes.length, read: vi.fn(async (at: number, size: number) => bytes.slice(at, at + size)) };
  const storage = {
    allocate: vi.fn((size: number) => { const at = length; chunks.push(new Uint8Array(size)); length += size; return at; }),
    async read(at: number, size: number) { const all = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.length; } return all.slice(at, at + size); },
    write: vi.fn(async (at: number, data: Uint8Array) => { for (const chunk of chunks) { if (at < chunk.length) { chunk.set(data, at); return; } at -= chunk.length; } })
  };
  return { source, storage, signal: new AbortController().signal };
}

// ImageMagick 7.1.2-35 Q16-HDRI: magick input.fits -depth 16 -endian MSB gray:-.
// Samples are stored bottom-up; the expected values are the complete output plane.
it.each([
  { name: "signed 16-bit", bitpix: 16, samples: [-32768, -1, 0, 1, 16384, 32767], extra: {}, expected: [1, 16384, 32767, 0, 0, 0] },
  { name: "unsigned 16-bit offset", bitpix: 16, samples: [-32768, -1, 0, 1, 16384, 32767], extra: { BZERO: 32768 }, expected: [32769, 49152, 65535, 0, 32767, 32768] },
  { name: "signed 32-bit", bitpix: 32, samples: [-2147483648, -1, 0, 1, 1073741824, 2147483647], extra: {}, expected: [0, 16384, 32768, 0, 0, 0] },
  { name: "float", bitpix: -32, samples: [-2, -1, 0, 1, 2, 3], extra: {}, expected: [39321, 52428, 65535, 0, 13107, 26214] },
  { name: "double", bitpix: -64, samples: [-2, -1, 0, 1, 2, 3], extra: {}, expected: [39321, 52428, 65535, 0, 13107, 26214] },
  { name: "scaled bytes", bitpix: 8, samples: [0, 64, 255, 128, 32, 16], extra: { BSCALE: 2, BZERO: 10 }, expected: [65535, 19018, 10794, 2570, 35466, 65535] },
  { name: "scaled shorts", bitpix: 16, samples: [0, 64, 255, 128, 32, 16], extra: { BSCALE: "2D0", BZERO: 32768 }, expected: [33024, 32832, 32800, 32768, 32896, 33278] }
])("decodes $name in memory and bounded storage", async ({ bitpix, samples, extra, expected }) => {
  const bytes = fits(bitpix, samples, extra), { source, storage, signal } = retained(bytes);
  const image = decodeFitsImage(bytes), stored = await decodeFitsToStorage(source, storage, signal);
  const rgba = expected.flatMap(value => [value, value, value, 65535]);
  expect(Array.from(image.data16!)).toEqual(rgba);
  expect(image.data).toEqual(Uint8Array.from(rgba, value => Math.round(value / 257)));
  expect(new Uint16Array((await storage.read(stored.storedData16!.position, rgba.length * 2)).buffer)).toEqual(image.data16);
  expect(await storage.read(stored.position, rgba.length)).toEqual(image.data);
  expect(source.read.mock.calls.every(([, count]) => count <= 4096)).toBe(true);
  expect(storage.write.mock.calls.every(([, data]) => data.length <= 4096)).toBe(true);
});

it.each([1, 3, 4])("selects planes from NAXIS=%s without flattening rows", async axes => {
  const bytes = fits(8, axes === 1 ? [0, 64, 255] : [0, 64, 255, 128, 32, 16, 255, 192, 0, 127, 223, 239], { NAXIS: axes, NAXIS2: axes === 1 ? 1 : 2, ...(axes > 1 ? { NAXIS3: 2 } : {}), ...(axes === 4 ? { NAXIS4: 1 } : {}) });
  const { source, storage, signal } = retained(bytes), page = axes === 1 ? 0 : 1;
  expect(readFitsHeader(bytes).metadata).toMatchObject({ width: 3, height: axes === 1 ? 1 : 2, ...(axes > 1 ? { pages: 2 } : {}) });
  expect((await readFitsFromSource(source, signal)).metadata).toEqual(readFitsHeader(bytes).metadata);
  const image = decodeFitsImage(bytes, { page }), stored = await decodeFitsToStorage(source, storage, signal, { page });
  expect(Array.from(image.data).filter((_, index) => index % 4 === 0)).toEqual(axes === 1 ? [0, 64, 255] : [127, 223, 239, 255, 192, 0]);
  expect(await storage.read(stored.position, image.data.length)).toEqual(image.data);
  expect(() => decodeFitsImage(bytes, { page: page + 1 })).toThrow("page out of range");
});

it("bounds high-depth allocations, validates the whole cube and supports cancellation during extrema scanning", async () => {
  const bytes = fits(-64, Array<number>(6000).fill(1), { NAXIS1: 3000, NAXIS2: 2 });
  const { source, storage, signal } = retained(bytes);
  await expect(decodeFitsToStorage(source, storage, signal, { limitInputPixels: 5999 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  const controller = new AbortController(), reason = new Error("cancel extrema");
  source.read.mockImplementation(async (at, size) => { if (at >= 4096) controller.abort(reason); return bytes.slice(at, at + size); });
  await expect(decodeFitsToStorage(source, storage, controller.signal)).rejects.toBe(reason);
  expect(storage.allocate).not.toHaveBeenCalled();
  const cube = fits(16, [1, 2, 3, 4, 5, 6], { NAXIS: 3, NAXIS3: 2 }).slice(0, 2892);
  expect(() => decodeFitsImage(cube)).toThrow("Truncated FITS raster");
});

it("decodes signed 64-bit samples and explicit floating ranges using FITS scaling", async () => {
  // FITS physical sample = BZERO + BSCALE * stored sample, with signed big-endian integers.
  for (const bytes of [
    fits(64, [-(2 ** 63), 0, 2 ** 62], { NAXIS: 1, BZERO: 2 ** 63 }),
    fits(-64, [-1, 0, 0.5], { NAXIS: 1, DATAMIN: -1, DATAMAX: 1 })
  ]) {
    const { source, storage, signal } = retained(bytes), image = decodeFitsImage(bytes);
    expect(Array.from(image.data).filter((_, index) => index % 4 === 0)).toEqual([0, 128, 191]);
    const stored = await decodeFitsToStorage(source, storage, signal);
    expect(await storage.read(stored.position, image.data.length)).toEqual(image.data);
  }
});

it.each([
  { BSCALE: "NaN" }, { BZERO: "Infinity" }, { DATAMAX: "bad" }, { NAXIS1: -1 },
  { NAXIS: 3, NAXIS3: 0 }, { NAXIS: 4, NAXIS3: 2, NAXIS4: Number.MAX_SAFE_INTEGER }
])("rejects invalid dimensions and scaling before allocation: %j", async extra => {
  const { source, storage, signal } = retained(fits(8, [1, 2, 3, 4, 5, 6], extra));
  await expect(decodeFitsToStorage(source, storage, signal)).rejects.toThrow("Invalid FITS");
  expect(storage.allocate).not.toHaveBeenCalled();
});
