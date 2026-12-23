import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";
import fixtures from "../../../tests/fixtures/media/rla-input-fixtures.json" with { type: "json" };

// Independently authored RGB and matte fixtures, checked against ImageMagick 7.1.2-35.
for (const [name, fixture] of Object.entries(fixtures)) {
  it(`decodes ${name} through buffered and retained dispatch`, async () => {
    const bytes = Buffer.from(fixture.input, "hex"), expected = Buffer.from(fixture.rgba, "hex");
    const source = { size: bytes.length, async read(position: number, length: number) { return bytes.subarray(position, position + length); } };
    const metadata = readImageMetadata(bytes);
    expect(metadata).toMatchObject({ format: "rla", width: 2, height: 2, channels: name.includes("rgba") ? 4 : 3, hasAlpha: name.includes("rgba"), bitsPerSample: 8 });
    expect(decodeImage(bytes).data).toEqual(new Uint8Array(expected));
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    try {
      expect(await readImageMetadataFromSource(source, signal)).toEqual(metadata);
      const image = await decodeImageToStorage(source, storage, signal);
      expect(await storage.read(image.position, 16)).toEqual(new Uint8Array(expected));
    } finally { await storage.close(); await fs.destroy(); }
  });
}

const input = () => new Uint8Array(Buffer.from(fixtures["RLA-rgba-suffix"].input, "hex"));
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

for (const retained of [false, true]) {
  async function decode(bytes: Uint8Array) {
    if (!retained) return decodeImage(bytes, { format: "rla" });
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    try {
      const image = await decodeImageToStorage(source(bytes), storage, signal, { format: "rla" });
      return { ...image, data: await storage.read(image.position, image.width * image.height * 4) };
    } finally { await storage.close(); await fs.destroy(); }
  }

  it(`follows scanline offsets instead of assuming file order (${retained})`, async () => {
    const bytes = input(), view = new DataView(bytes.buffer);
    view.setUint32(740, 768); view.setUint32(744, 748);
    const expected = Buffer.from(fixtures["RLA-rgba-suffix"].rgba, "hex");
    expect((await decode(bytes)).data).toEqual(new Uint8Array(Buffer.concat([expected.subarray(8), expected.subarray(0, 8)])));
  });

  it(`decodes repeat packets as well as literal packets (${retained})`, async () => {
    const bytes = input();
    // Replace the first channel with a two-pixel repeat, shortening just that stream.
    bytes.set([0, 2, 1, 23], 748);
    bytes.copyWithin(752, 753, 768);
    expect((await decode(bytes)).data).toEqual(new Uint8Array(Buffer.from("ff0000ff00ff00801700ff4017478b00", "hex")));
  });

  it(`rejects unsupported headers, bad offsets and invalid RLE (${retained})`, async () => {
    for (const [offset, value] of [[2, 65535], [10, 2], [18, 4], [20, 1], [22, 2], [24, 1], [658, 16], [660, 4], [662, 16], [738, 1], [750, 0xfd00], [748, 0], [748, 65535], [748, 2]] as const) {
      const bytes = input(); new DataView(bytes.buffer).setUint16(offset, value);
      await expect(decode(bytes)).rejects.toThrow("RLA");
    }
    for (const value of [0, 740, 747, 0xffffffff]) {
      const bytes = input(); new DataView(bytes.buffer).setUint32(740, value);
      await expect(decode(bytes)).rejects.toThrow("RLA");
    }
    for (const length of [27, 739, 747, input().length - 1]) await expect(decode(input().subarray(0, length))).rejects.toThrow("RLA");
  });
}

it("checks pixel limits and storage reservation before decoding, and honors cancellation", async () => {
  const bytes = input(), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  expect(() => decodeImage(bytes, { limitInputPixels: 3 })).toThrow("pixel limit");
  await expect(readImageMetadataFromSource(source(bytes), signal, { limitInputPixels: 3 })).rejects.toThrow("pixel limit");
  await expect(decodeImageToStorage(source(bytes), storage, signal, { limitInputPixels: 3 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  storage.allocate.mockImplementationOnce(() => { throw new Error("quota"); });
  await expect(decodeImageToStorage(source(bytes), storage, signal)).rejects.toThrow("quota");
  expect(storage.write).not.toHaveBeenCalled();
  const controller = new AbortController(); controller.abort(new Error("cancelled"));
  await expect(decodeImageToStorage(source(bytes), storage, controller.signal)).rejects.toThrow("cancelled");
  const during = new AbortController();
  storage.write.mockImplementationOnce(async () => { during.abort(new Error("cancelled during decode")); });
  await expect(decodeImageToStorage(source(bytes), storage, during.signal)).rejects.toThrow("cancelled during decode");
  const short = source(bytes);
  short.read.mockImplementation(async (offset, length) => bytes.subarray(offset, offset + length - Number(length > 740)));
  await expect(decodeImageToStorage(short, storage, signal)).rejects.toThrow("Truncated RLA");
});

it("keeps borrowed reads and writes within 4 KiB for wide scanlines", async () => {
  const width = 4097, packets: number[] = [];
  for (let x = 0; x < width; x += 128) {
    const count = Math.min(128, width - x);
    packets.push(256 - count, ...Array.from({ length: count }, (_, i) => (x + i) % 256));
  }
  const bytes = new Uint8Array(744 + 4 * (packets.length + 2)); bytes.set(input().subarray(0, 740));
  const view = new DataView(bytes.buffer);
  for (const offset of [2, 10]) view.setInt16(offset, width - 1);
  for (const offset of [6, 14]) view.setInt16(offset, 0);
  view.setUint32(740, 744);
  for (let channel = 0; channel < 4; channel++) {
    const offset = 744 + channel * (packets.length + 2);
    view.setUint16(offset, packets.length); bytes.set(packets, offset + 2);
  }
  const scratch = new Uint8Array(4096), retained = source(bytes);
  retained.read.mockImplementation(async (position, length) => {
    scratch.fill(0); scratch.set(bytes.subarray(position, position + length));
    return scratch.subarray(0, length);
  });
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal, storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
  const write = vi.spyOn(storage, "write");
  try {
    const image = await decodeImageToStorage(retained, storage, signal);
    const expected = Uint8Array.from({ length: width * 4 }, (_, i) => Math.floor(i / 4) % 256);
    for (let offset = 0; offset < expected.length; offset += 4096) {
      const length = Math.min(4096, expected.length - offset);
      expect(await storage.read(image.position + offset, length)).toEqual(expected.subarray(offset, offset + length));
    }
    expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
    expect(Math.max(...write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
  } finally { await storage.close(); await fs.destroy(); }
});

it("does not mistake WBMP pixel bytes for an RLA revision marker", async () => {
  const bytes = new Uint8Array(36); bytes.set([0, 0, 8, 32]); bytes[26] = 255; bytes[27] = 254;
  expect(readImageMetadata(bytes)).toMatchObject({ format: "wbmp", width: 8, height: 32 });
  expect(await readImageMetadataFromSource(source(bytes), new AbortController().signal)).toMatchObject({ format: "wbmp", width: 8, height: 32 });
  expect(decodeImage(bytes).data.length).toBe(8 * 32 * 4);
});
