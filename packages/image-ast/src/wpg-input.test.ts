import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";
import fixture from "./fixtures/wpg.json" with { type: "json" };

const input = () => new Uint8Array(Buffer.from(fixture.input, "base64"));
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });
function storage() {
  let data = new Uint8Array();
  return {
    allocate: vi.fn((length: number) => { data = new Uint8Array(length); return 0; }),
    write: vi.fn(async (position: number, bytes: Uint8Array) => { data.set(bytes, position); }),
    read: vi.fn(async (position: number, length: number) => data.slice(position, position + length))
  };
}

for (const retained of [false, true]) {
  it(`decodes the independent WPG fixture (retained=${retained})`, async () => {
    const bytes = input(), backing = storage(), signal = new AbortController().signal;
    const image = retained ? await decodeImageToStorage(source(bytes), backing, signal) : decodeImage(bytes);
    const data = "data" in image ? image.data : await backing.read(image.position, image.width * image.height * 4);
    expect(image).toMatchObject({ format: "wpg", width: 64, height: 64, hasAlpha: false });
    expect(createHash("sha256").update(data).digest("hex")).toBe(fixture.sha256);
    for (const { x, y, rgba } of fixture.samples) expect([...data.subarray((y * 64 + x) * 4, (y * 64 + x + 1) * 4)]).toEqual(rgba);
  });
}

it("reads WPG metadata without the palette or compressed bitmap", async () => {
  const bytes = input(), retained = source(bytes);
  expect(await readImageMetadataFromSource(retained, new AbortController().signal)).toEqual(readImageMetadata(bytes));
  expect(retained.read.mock.calls.reduce((sum, [, length]) => sum + length, 0)).toBeLessThan(220);
});

it("admits WPG storage and pixel limits before decoding", async () => {
  const bytes = input(), retained = source(bytes), backing = storage(), signal = new AbortController().signal;
  expect(() => decodeImage(bytes, { limitInputPixels: 4095 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(retained, backing, signal, { limitInputPixels: 4095 })).rejects.toThrow("pixel limit");
  expect(backing.allocate).not.toHaveBeenCalled();
  const refused = new Error("storage budget"); backing.allocate.mockImplementation(() => { throw refused; });
  await expect(decodeImageToStorage(retained, backing, signal)).rejects.toBe(refused);
  expect(backing.write).not.toHaveBeenCalled();
  expect(retained.read.mock.calls.every(([, length]) => length <= 54)).toBe(true);
});

it("bounds WPG retained work, owns borrowed bytes, and propagates cancellation", async () => {
  const bytes = input(), retained = source(bytes), backing = storage(), scratch = new Uint8Array(4096), controller = new AbortController();
  retained.read.mockImplementation(async (position, length) => {
    scratch.fill(0); scratch.set(bytes.subarray(position, position + length)); return scratch.subarray(0, length);
  });
  const image = await decodeImageToStorage(retained, backing, controller.signal);
  expect(await backing.read(image.position, 64 * 64 * 4)).toEqual(decodeImage(bytes).data);
  expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
  expect(Math.max(...backing.write.mock.calls.map(([, bytes]) => bytes.length))).toBeLessThanOrEqual(4096);
  const cancelled = new Error("cancel WPG");
  backing.write.mockImplementationOnce(async () => { controller.abort(cancelled); });
  await expect(decodeImageToStorage(retained, backing, controller.signal)).rejects.toBe(cancelled);
  retained.read.mockClear();
  await expect(readImageMetadataFromSource(retained, controller.signal)).rejects.toBe(cancelled);
  expect(() => decodeImage(bytes, { signal: controller.signal })).toThrow(cancelled);
  expect(retained.read).not.toHaveBeenCalled();
});

function bitmap(pixels: number[], width = 3, height = 3, depth = 8) {
  const header = [255, 87, 80, 67, 16, 0, 0, 0, 1, 22, 1, 0, 0, 0, 0, 0];
  const payload = [width & 255, width >> 8, height & 255, height >> 8, depth, 0, 0, 0, 0, 0, ...pixels];
  return new Uint8Array([...header, 11, payload.length, ...payload, 16, 0]);
}

for (const retained of [false, true]) {
  async function decode(bytes: Uint8Array) {
    if (!retained) return decodeImage(bytes).data;
    const backing = storage(), image = await decodeImageToStorage(source(bytes), backing, new AbortController().signal);
    return backing.read(image.position, image.width * image.height * 4);
  }

  it(`reads literals across rows, byte runs, white runs, repeated rows and packed depths (retained=${retained})`, async () => {
    const black = [0, 0, 0, 255], white = [255, 255, 255, 255];
    expect([...await decode(bitmap([0x86, 0, 0, 1]))]).toEqual(Array(9).fill(black).flat());
    expect([...await decode(bitmap([2, 0x80, 0x40, 0, 1], 2, 3, 1))]).toEqual([white, black, black, white, black, white].flat());
    expect([...await decode(bitmap([0x80, 2], 8, 2, 1))]).toEqual(Array(16).fill(white).flat());
    expect([...await decode(bitmap([1, 0x12], 2, 1, 4))]).toEqual([0, 168, 0, 255, 0, 0, 168, 255]);
    expect([...await decode(bitmap([1, 0x60], 2, 1, 2))]).toEqual([0, 168, 0, 255, 0, 0, 168, 255]);
    expect([...await decode(bitmap([6, 1, 2, 3, 4, 5, 6], 2, 1, 24))]).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
  });

  it(`rejects invalid WPG headers, records and runs (retained=${retained})`, async () => {
    for (const pixels of [[0, 1], [0x80, 0], [0x80, 10], [0x8a, 1], [1], [1, 0, 0, 1], [0x83, 0, 0, 3], [0x83, 0, 0, 0]]) {
      await expect(decode(bitmap(pixels))).rejects.toThrow("WPG");
    }
    for (const [offset, value] of [[4, 0], [4, 255], [9, 0], [10, 2], [12, 1], [17, 255], [18, 0], [22, 3]]) {
      const bytes = bitmap([0x89, 0]); bytes[offset!] = value!;
      await expect(decode(bytes)).rejects.toThrow("WPG");
    }
    const palette = input(); palette[30] = 1; palette[31] = 2;
    await expect(decode(palette)).rejects.toThrow("WPG palette");
    const truncated = input().subarray(0, input().length - 3);
    await expect(decode(truncated)).rejects.toThrow("WPG record");
  });
}

it("rejects short retained WPG header reads", async () => {
  const bytes = input(), retained = source(bytes);
  retained.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - Number(length === 16)));
  await expect(readImageMetadataFromSource(retained, new AbortController().signal)).rejects.toThrow("Truncated WPG");
});

it("selects WPG pages and accepts five-byte record lengths", async () => {
  const first = bitmap([0x83, 0], 3, 1), second = bitmap([0x80, 1], 8, 1, 1);
  const bytes = new Uint8Array([...first.subarray(0, first.length - 2), 11, 255, 0, 128, second[17]!, 0, ...second.subarray(18)]);
  const signal = new AbortController().signal;
  for (const page of [0, 1]) {
    const metadata = readImageMetadata(bytes, { page });
    expect(metadata).toMatchObject({ pages: 2, width: page ? 8 : 3, height: 1 });
    expect(await readImageMetadataFromSource(source(bytes), signal, { page })).toEqual(metadata);
    const backing = storage(), image = await decodeImageToStorage(source(bytes), backing, signal, { page });
    expect(await backing.read(image.position, image.width * 4)).toEqual(decodeImage(bytes, { page }).data);
  }
  for (const page of [-1, 0.5, 2]) {
    expect(() => readImageMetadata(bytes, { page })).toThrow("WPG page");
    await expect(readImageMetadataFromSource(source(bytes), signal, { page })).rejects.toThrow("WPG page");
  }
});
