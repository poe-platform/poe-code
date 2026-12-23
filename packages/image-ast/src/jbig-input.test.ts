import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, onTestFinished, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource, encodeImage, type RgbaImage } from "./index.js";

// ImageMagick 7.1.2-35 / JBIG 2.1: one plane, four two-row stripes.
const fixtures = [
  { hex: "000001000000000800000008000000020800031cf9ff0280ff02ff02ff02", gray: 0 },
  { hex: "000001000000000800000008000000020800031cff02ff02ff02ff02", gray: 255 }
];
const patternRows = ["10101010101001010", "01001010101010100", "01010100101010101", "01010101010010101", "10010101010101001", "10101001010101010", "10101010100101010", "00101010101010010", "01010010101010101"];
const patternHex = ["0000010000000011000000090000000208000300c129c340ff023d1bbe60ff02ec5540ff02498cff02ff02", "000001000000001100000009000000020800031ce09a8a60ff021eeae5c8ff02c6be20ff021690ff0225ff02", "000001000000001100000009000000020800035ce1bfd380ff02035f40ff029650ff029c60ff0250ff02"];
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

for (const retained of [false, true]) {
  it.each([
    ...fixtures.map(({ hex, gray }) => ({ hex, width: 8, height: 8, pixels: Uint8Array.from({ length: 256 }, (_, i) => i % 4 === 3 ? 255 : gray) })),
    ...patternHex.map(hex => ({ hex, width: 17, height: 9, pixels: Uint8Array.from(patternRows.flatMap(row => [...row].flatMap(bit => [bit === "1" ? 0 : 255, bit === "1" ? 0 : 255, bit === "1" ? 0 : 255, 255]))) }))
  ])(`decodes native JBIG stripes and templates, retained=${retained}, $hex`, async ({ hex, width, height, pixels: expected }) => {
    const bytes = Buffer.from(hex, "hex"), original = bytes.slice();
    const metadata = { format: "jbig", width, height, channels: 1, bitsPerSample: 1, hasAlpha: false };
    const signal = new AbortController().signal;
    const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    try {
      expect(retained ? await readImageMetadataFromSource(source(bytes), signal) : readImageMetadata(bytes)).toMatchObject(metadata);
      const result = retained ? await decodeImageToStorage(source(bytes), storage, signal) : decodeImage(bytes);
      const pixels = "position" in result ? await storage.read(result.position, width * height * 4) : result.data;
      expect(pixels).toEqual(expected);
      expect(bytes).toEqual(original);
    } finally { await storage.close(); }
  });
}

for (const kind of [1, 2]) it(`preserves genuine multi-entry ${kind === 1 ? "ICO" : "CUR"} dispatch`, async () => {
  const image: RgbaImage = { width: 1, height: 1, format: "raw", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true, data: Uint8Array.of(1, 2, 3, 255) };
  const bytes = encodeImage({ ...image, icoPages: Array.from({ length: 16 }, () => image) }, { format: "ico" }).data;
  bytes[2] = kind;
  expect(readImageMetadata(bytes).format).toBe(kind === 1 ? "ico" : "cur");
  expect((await readImageMetadataFromSource(source(bytes), new AbortController().signal)).format).toBe(kind === 1 ? "ico" : "cur");
  expect(decodeImage(bytes).data).toEqual(image.data);
  const broken = bytes.subarray(0, 22);
  expect(() => decodeImage(broken)).toThrow("ICO");
});

it("checks JBIG limits, cancellation, short reads and framing before publishing output", async () => {
  const bytes = Buffer.from(fixtures[0]!.hex, "hex"), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  expect(() => decodeImage(bytes, { limitInputPixels: 63 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(source(bytes), storage, signal, { limitInputPixels: 63 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  const controller = new AbortController(); controller.abort(new Error("cancelled"));
  await expect(decodeImageToStorage(source(bytes), storage, controller.signal)).rejects.toThrow("cancelled");
  const short = source(bytes);
  short.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - Number(position === 20)));
  await expect(decodeImageToStorage(short, storage, signal)).rejects.toThrow("Truncated JBIG");
  for (const length of [19, 20, 21, bytes.length - 1, bytes.length - 2]) {
    expect(() => decodeImage(bytes.subarray(0, length), { format: "jbig" })).toThrow("JBIG");
    await expect(decodeImageToStorage(source(bytes.subarray(0, length)), storage, signal, { format: "jbig" })).rejects.toThrow("JBIG");
  }
  for (const [offset, value] of [[1, 1], [2, 2], [3, 1], [7, 0], [18, 1], [19, 32], [bytes.length - 1, 4]]) {
    const invalid = new Uint8Array(bytes); invalid[offset!] = value!;
    expect(() => decodeImage(invalid, { format: "jbig" })).toThrow("JBIG");
    await expect(decodeImageToStorage(source(invalid), storage, signal, { format: "jbig" })).rejects.toThrow("JBIG");
  }
});

it("bounds JBIG retained IO and stops when cancellation arrives during decoding", async () => {
  // A typical white image may omit every arithmetic byte; its stripe marker is required.
  const bytes = Buffer.from("0000010000004e21000000020000000208000308ff02", "hex");
  const input = source(bytes), controller = new AbortController();
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async (_position: number, data: Uint8Array) => {
    expect(data.length).toBeLessThanOrEqual(4096); expect(data.every(byte => byte === 255)).toBe(true);
  }), read: vi.fn(async () => new Uint8Array()) };
  await decodeImageToStorage(input, storage, controller.signal);
  expect(storage.write.mock.calls.reduce((sum, [, bytes]) => sum + bytes.length, 0)).toBe(20001 * 2 * 4);
  expect(Math.max(...input.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
  storage.write.mockImplementationOnce(async () => { controller.abort(new Error("cancelled during decoding")); });
  await expect(decodeImageToStorage(input, storage, controller.signal)).rejects.toThrow("cancelled during decoding");
});

it("admits and releases JBIG scratch memory on success, write failure and budget refusal", async () => {
  const bytes = Buffer.from(fixtures[0]!.hex, "hex"), signal = new AbortController().signal;
  const release = vi.fn(), reserve = vi.fn(() => release);
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()), memoryBudget: { reserve } };
  await decodeImageToStorage(source(bytes), storage, signal);
  expect(reserve).toHaveBeenCalledWith(3 + 1024 + 3 * 4096); expect(release).toHaveBeenCalledTimes(1);
  storage.write.mockRejectedValueOnce(new Error("write refused"));
  await expect(decodeImageToStorage(source(bytes), storage, signal)).rejects.toThrow("write refused");
  expect(release).toHaveBeenCalledTimes(2);
  reserve.mockImplementationOnce(() => { throw new Error("memory refused"); });
  const input = source(bytes);
  await expect(decodeImageToStorage(input, storage, signal)).rejects.toThrow("memory refused");
  expect(input.read.mock.calls.every(([position]) => position === 0)).toBe(true);
  expect(() => decodeImage(bytes, { checkBudget() { throw new Error("work refused"); } })).toThrow("work refused");
});
