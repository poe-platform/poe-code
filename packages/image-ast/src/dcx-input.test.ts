import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";
import fixtures from "./fixtures/dcx.json" with { type: "json" };

const input = (multiple = false) => new Uint8Array(Buffer.from(multiple ? fixtures.twoPages : fixtures.input, "base64"));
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
  async function decode(bytes: Uint8Array, page = 0) {
    if (!retained) return decodeImage(bytes, { page });
    const backing = storage(), image = await decodeImageToStorage(source(bytes), backing, new AbortController().signal, { page });
    return { ...image, data: await backing.read(image.position, image.width * image.height * 4) };
  }

  it(`reads the independent 64x64 DCX alpha fixture (retained=${retained})`, async () => {
    const image = await decode(input());
    expect(image).toMatchObject({ format: "dcx", width: 64, height: 64, channels: 4, hasAlpha: true, pages: 1 });
    for (const { x, y, rgba } of fixtures.samples) expect([...image.data.subarray((y * 64 + x) * 4, (y * 64 + x + 1) * 4)]).toEqual(rgba);
  });

  it(`selects both independently recorded DCX pages (retained=${retained})`, async () => {
    for (const [page, expected] of fixtures.frames.entries()) {
      const image = await decode(input(true), page);
      expect(image).toMatchObject({ format: "dcx", width: expected.width, height: expected.height, pages: 2, hasAlpha: false });
      expect(Buffer.from(image.data).toString("hex")).toBe(expected.rgba);
    }
    await expect(decode(input(true), 2)).rejects.toThrow("DCX page");
    await expect(decode(input(true), -1)).rejects.toThrow("DCX page");
    await expect(decode(input(true), 0.5)).rejects.toThrow("DCX page");
  });

  it(`keeps plain PCX RGB and alpha payloads readable (retained=${retained})`, async () => {
    const image = await decode(input().subarray(4100));
    expect(image).toMatchObject({ format: "pcx", hasAlpha: true });
    for (const { x, y, rgba } of fixtures.samples) expect([...image.data.subarray((y * 64 + x) * 4, (y * 64 + x + 1) * 4)]).toEqual(rgba);
    const bytes = input(true), end = new DataView(bytes.buffer).getUint32(8, true);
    expect(Buffer.from((await decode(bytes.subarray(4100, end))).data).toString("hex")).toBe(fixtures.frames[0]!.rgba);
  });

  it(`rejects invalid directories and page boundaries (retained=${retained})`, async () => {
    for (const offset of [0, 4099, input(true).length, 0xffffffff]) {
      const bytes = input(true); new DataView(bytes.buffer).setUint32(4, offset, true);
      await expect(decode(bytes)).rejects.toThrow("DCX");
    }
    for (const offset of [4100, 4099, 4101]) {
      const bytes = input(true); new DataView(bytes.buffer).setUint32(8, offset, true);
      await expect(decode(bytes)).rejects.toThrow("DCX");
    }
    const unterminated = new Uint8Array(4100 + 1024 * 128), view = new DataView(unterminated.buffer);
    view.setUint32(0, 987654321, true);
    for (let page = 0; page < 1024; page++) view.setUint32(4 + page * 4, 4100 + page * 128, true);
    await expect(decode(unterminated)).rejects.toThrow("DCX");
    await expect(decode(input().subarray(0, 4099))).rejects.toThrow("DCX");
    const invalid = input(); invalid[4100] = 0;
    await expect(decode(invalid)).rejects.toThrow("PCX");
    const truncated = input(true), next = new DataView(truncated.buffer).getUint32(8, true);
    new DataView(truncated.buffer).setUint32(8, next - 1, true);
    await expect(decode(truncated)).rejects.toThrow("PCX");
  });
}

it("inspects only the DCX directory and selected PCX header", async () => {
  const bytes = input(true), retained = source(bytes), signal = new AbortController().signal;
  for (const page of [0, 1]) {
    const metadata = await readImageMetadataFromSource(retained, signal, { page });
    expect(metadata).toEqual(readImageMetadata(bytes, { page }));
    expect(metadata).toMatchObject({ format: "dcx", pages: 2, width: fixtures.frames[page]!.width, size: bytes.length });
  }
  expect(retained.read.mock.calls.every(([position, length]) => position < 4100 ? position + length <= 4100 : length <= 128)).toBe(true);
  expect(retained.read.mock.calls.reduce((sum, [, length]) => sum + length, 0)).toBeLessThan(9000);
});

it("checks DCX pixel limits and storage admission before reading pixels", async () => {
  const bytes = input(), retained = source(bytes), backing = storage(), signal = new AbortController().signal;
  expect(() => decodeImage(bytes, { limitInputPixels: 4095 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(retained, backing, signal, { limitInputPixels: 4095 })).rejects.toThrow("pixel limit");
  expect(backing.allocate).not.toHaveBeenCalled();
  const refused = new Error("storage budget"); backing.allocate.mockImplementation(() => { throw refused; });
  await expect(decodeImageToStorage(retained, backing, signal)).rejects.toBe(refused);
  expect(backing.write).not.toHaveBeenCalled();
  expect(retained.read.mock.calls.every(([position, length]) => position < 4100 || position + length <= 4228)).toBe(true);
});

it("bounds retained reads and writes, owns borrowed ranges, and preserves cancellation", async () => {
  const bytes = input(), retained = source(bytes), scratch = new Uint8Array(4100), backing = storage();
  const controller = new AbortController();
  retained.read.mockImplementation(async (position, length) => {
    scratch.fill(0); scratch.set(bytes.subarray(position, position + length)); return scratch.subarray(0, length);
  });
  const image = await decodeImageToStorage(retained, backing, controller.signal);
  expect(await backing.read(image.position, 64 * 64 * 4)).toEqual(decodeImage(bytes).data);
  expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4100);
  expect(Math.max(...backing.write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
  const cancelled = new Error("cancel DCX");
  backing.write.mockImplementationOnce(async () => { controller.abort(cancelled); });
  await expect(decodeImageToStorage(retained, backing, controller.signal)).rejects.toBe(cancelled);
  retained.read.mockClear();
  await expect(readImageMetadataFromSource(retained, controller.signal)).rejects.toBe(cancelled);
  expect(retained.read).not.toHaveBeenCalled();
});

it("rejects short retained DCX directory reads", async () => {
  const bytes = input(), retained = source(bytes);
  retained.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - Number(length > 138)));
  await expect(readImageMetadataFromSource(retained, new AbortController().signal)).rejects.toThrow("Truncated DCX");
});
