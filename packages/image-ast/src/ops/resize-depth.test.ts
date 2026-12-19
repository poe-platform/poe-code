import { expect, it, vi } from "vitest";
import type { ResizeKernel, RgbaImage } from "../ast.js";
import { resizeImage } from "./resize.js";
import { resizeStoredImage } from "./storage-resize.js";
import type { ResizeSpec } from "./resize-math.js";

function fixture(constant = false, alpha = false) {
  const data16 = Uint16Array.from({ length: 16 * 12 * 4 }, (_, i) => i % 4 === 3 ? alpha ? 32123 : 65535 : constant ? 42123 : Math.floor(i / 4) * 337);
  const image: RgbaImage = { width: 16, height: 12, data16, data: Uint8Array.from(data16, value => Math.round(value / 257)),
    format: "png", space: "b-w", depth: "ushort", channels: alpha ? 2 : 1, hasAlpha: alpha, density: 72 };
  const memory = new Uint8Array(300000), borrowed = new Uint8Array(4096);
  memory.set(image.data, 8); memory.set(new Uint8Array(data16.buffer), 8 + image.data.length);
  let end = 8 + image.data.length + data16.byteLength;
  const storage = {
    allocate: vi.fn((length: number) => { const position = end; end += length; if (end > memory.length) throw new Error("quota"); return position; }),
    read: vi.fn(async (position: number, length: number) => {
      if (position < 8 || length > 4096 || position + length > end) throw new Error("unallocated read");
      borrowed.set(memory.subarray(position, position + length)); return borrowed.subarray(0, length);
    }),
    write: vi.fn(async (position: number, bytes: Uint8Array) => {
      if (position < 8 || bytes.length > 4096 || position + bytes.length > end) throw new Error("unallocated write");
      memory.set(bytes, position);
    })
  };
  const { data, data16: ignored, ...metadata } = image;
  const stored = { ...metadata, position: 8, storedData16: { position: 8 + data.length, length: data16.length } };
  return { image, stored, memory, storage };
}
const spec: ResizeSpec = { width: 8, height: 6, fit: "fill", kernel: "lanczos3", position: "center", background: { r: 0, g: 0, b: 0, a: 255 }, withoutEnlargement: false, withoutReduction: false };

for (const kernel of ["nearest", "linear", "cubic", "mitchell", "lanczos2", "lanczos3"] as ResizeKernel[]) {
  it.each([[8, 6], [32, 24], [5, 7], [3, 2], [16, 12]])(`preserves ushort samples and bounded retained parity with ${kernel}: %j`, async (width, height) => {
    const { image, stored, memory, storage } = fixture();
    const options = { ...spec, width, height, kernel };
    const expected = resizeImage(image, options);
    const actual = await resizeStoredImage(stored, storage, options, new AbortController().signal);
    const samples = new Uint16Array(memory.buffer, actual.storedData16!.position, actual.storedData16!.length);
    expect(samples).toHaveLength(width * height * 4);
    expect(samples).toEqual(expected.data16);
    expect(memory.slice(actual.position, actual.position + width * height * 4)).toEqual(expected.data);
    expect(memory.slice(8, 8 + image.data.length)).toEqual(image.data);
    if (width === 16) { expect(samples).toEqual(image.data16); expect(storage.allocate).not.toHaveBeenCalled(); }
    else expect(storage.allocate.mock.calls.some(([length]) => length === width * height * 8)).toBe(true);
    expect(storage.read.mock.calls.every(([, length]) => length <= 4096)).toBe(true);
    expect(storage.write.mock.calls.every(([, bytes]) => bytes.length <= 4096)).toBe(true);
  });
  it.each([[8, 6], [32, 24], [5, 7]])(`preserves a constant ushort field with ${kernel}: %j`, (width, height) => {
    const { image } = fixture(true);
    const output = resizeImage(image, { ...spec, width, height, kernel });
    expect(Array.from(output.data16!)).toEqual(Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 65535 : 42123));
  });
}

it.each(["cover", "contain"] as const)("keeps ushort planes aligned through %s", async fit => {
  const { image, stored, storage, memory } = fixture();
  const options = { ...spec, width: 11, height: 19, fit };
  const expected = resizeImage(image, options);
  const actual = await resizeStoredImage(stored, storage, options, new AbortController().signal);
  expect(new Uint16Array(memory.buffer, actual.storedData16!.position, actual.storedData16!.length)).toEqual(expected.data16);
});

it("samples exact source coordinates with nearest and interpolates full-depth values with linear", () => {
  const { image } = fixture();
  const nearest = resizeImage(image, { ...spec, kernel: "nearest" });
  for (let y = 0; y < 6; y++) for (let x = 0; x < 8; x++) expect(nearest.data16![(y * 8 + x) * 4]).toBe(((2 * y + 1) * 16 + 2 * x + 1) * 337);
  const linear = resizeImage(image, { ...spec, width: 32, height: 24, kernel: "linear" });
  for (let y = 1; y < 24; y++) for (let x = 1; x < 32; x++) expect(linear.data16![(y * 32 + x) * 4]).toBe(Math.round(((y / 2 - 0.5) * 16 + x / 2 - 0.5) * 337));
});

it.each(["cancel", "quota", "short read"])("propagates a 16-bit backing %s failure", async mode => {
  const { stored, storage } = fixture(), controller = new AbortController(), reason = new Error(mode);
  if (mode === "quota") storage.allocate.mockImplementationOnce(() => { throw reason; });
  else {
    const read = storage.read.getMockImplementation()!;
    storage.read.mockImplementationOnce(async (position, length) => {
      const bytes = await read(position, length);
      if (mode === "cancel") controller.abort(reason);
      return mode === "short read" ? bytes.subarray(1) : bytes;
    });
  }
  await expect(resizeStoredImage(stored, storage, spec, controller.signal)).rejects.toThrow(mode === "short read" ? "Truncated image backing storage" : mode);
  expect(storage.write).not.toHaveBeenCalled();
});

it("matches the Lanczos3 convolution over the full grayscale ramp", () => {
  // Independently evaluated two-pass, edge-clamped Lanczos3 convolution at scale 1/2.
  const expected = [2742,3426,4099,4772,5446,6118,6791,7475,13678,14362,15035,15708,16382,17054,17727,18411,24445,25129,25802,26475,27149,27821,28494,29178,35189,35873,36546,37219,37893,38565,39238,39922,45956,46640,47313,47986,48660,49332,50005,50689,56892,57576,58249,58922,59596,60268,60941,61625];
  const actual = resizeImage(fixture().image, spec);
  expect(Array.from(actual.data16!).filter((_, index) => index % 4 === 0)).toEqual(expected);
});

it("charges the additional ushort output plane before writing", async () => {
  const { stored, storage } = fixture(), allocate = storage.allocate.getMockImplementation()!;
  storage.allocate.mockImplementation(length => { if (length === 8 * 6 * 8) throw new Error("ushort quota"); return allocate(length); });
  await expect(resizeStoredImage(stored, storage, { ...spec, kernel: "nearest" }, new AbortController().signal)).rejects.toThrow("ushort quota");
  expect(storage.write).not.toHaveBeenCalled();
});

it("retains full-depth alpha through both resamplers", async () => {
  const { image, stored, storage, memory } = fixture(false, true);
  const expected = resizeImage(image, spec);
  const actual = await resizeStoredImage(stored, storage, spec, new AbortController().signal);
  expect(new Uint16Array(memory.buffer, actual.storedData16!.position, actual.storedData16!.length)).toEqual(expected.data16);
});
