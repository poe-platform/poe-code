import { createHash } from "node:crypto";
import { defaultRuntime, yieldEventLoop } from "@poe-code/compression";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { openFuseFile } from "@poe-code/safe-fs/runtime-core";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { withImageSource } from "../image-source.js";
import { decodeFitsToStorage, readFitsFromSource } from "./fits-input.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function fits(width: number, height: number) {
  const bytes = new Uint8Array(Math.ceil((2880 + width * height) / 2880) * 2880);
  const cards = [["SIMPLE", "T"], ["BITPIX", "8"], ["NAXIS", "2"], ["NAXIS1", String(width)], ["NAXIS2", String(height)]];
  bytes.fill(32, 0, 2880);
  bytes.set(new TextEncoder().encode(cards.map(([key, value]) => `${key!.padEnd(8)}= ${value!.padStart(20)}`.padEnd(80)).join("") + "END".padEnd(80)));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) bytes[2880 + y * width + x] = (y * 19 + x * 7) % 256;
  return bytes;
}

async function fixture(width: number, height: number, bytes = fits(width, height)) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/image.fits", bytes);
  const read = vi.spyOn(fs, "read"), release = vi.spyOn(fs, "release");
  const output = new Uint8Array(width * height * 4 + 11);
  const storage = {
    allocate: vi.fn((length: number) => { expect(length).toBe(width * height * 4); return 11; }),
    write: vi.fn(async (position: number, data: Uint8Array) => { output.set(data, position); }),
    async read(position: number, length: number) { return output.slice(position, position + length); }
  };
  return { fs, bytes, read, release, storage, output };
}

// Full RGBA SHA-256 recorded with ImageMagick 7.1.2-35 and 7.1.2-37:
// magick input.fits -depth 8 output.rgba
it.each([
  { width: 1, height: 1216, reads: 1, hash: "91d7ebcc78c77f4400979484c20eaa39aee23f5e818dadba0de72cceec2b7eb9" },
  { width: 1, height: 1217, reads: 3, hash: "b2c23d4741ad18cd21a8e4b44b713d5546434266bb182b51417b9ba4ae701a3b" },
  { width: 8, height: 1000, reads: 4, hash: "41a8c45b9adcbd6c5aef98b1c5db7ed31309ba8fa6fdbc6fa660a306308accfc" },
  { width: 1000, height: 8 }, // Same pixel work as the narrow 8 × 1000 image.
  { width: 1024, height: 4 }, // An exact work quantum needs no trailing turn.
  { width: 1220, height: 7 }, // Row fragments cross aligned source pages.
  { width: 4097, height: 3 } // Wider than a source page, with a one-pixel final fragment.
])("decodes $width × $height with pixel-bounded turns, page-bounded reads and complete RGBA", async ({ width, height, reads, hash }) => {
  const { fs, bytes, read, release, storage, output } = await fixture(width, height);
  const signal = new AbortController().signal;
  vi.spyOn(Date, "now").mockReturnValue(0);
  vi.spyOn(performance, "now").mockReturnValue(0);
  const turnPixels: number[] = [];
  const yieldTurn = defaultRuntime.yieldTurn;
  const turns = vi.spyOn(defaultRuntime, "yieldTurn").mockImplementation(async signal => {
    turnPixels.push(storage.write.mock.calls.reduce((sum, [, data]) => sum + data.length / 4, 0));
    await yieldTurn(signal);
  });
  const image = await withImageSource("/image.fits", fs, signal, source => decodeFitsToStorage(source, storage, signal, { limitInputPixels: width * height }));
  expect(image).toMatchObject({ width, height, position: 11 });
  expect(turns).toHaveBeenCalledTimes(Math.ceil(width * height / 4096));
  expect(turnPixels).toEqual(Array.from({ length: Math.ceil(width * height / 4096) }, (_, i) => i * 4096));
  expect(turns.mock.calls.every(([seenSignal]) => seenSignal === signal)).toBe(true);
  const expected = Uint8Array.from({ length: width * height * 4 }, (_, index) => {
    const pixel = Math.floor(index / 4), x = pixel % width, y = height - 1 - Math.floor(pixel / width);
    return index % 4 === 3 ? 255 : (y * 19 + x * 7) % 256;
  });
  expect(output.subarray(11)).toEqual(expected);
  if (hash) expect(createHash("sha256").update(output.subarray(11)).digest("hex")).toBe(hash);
  expect(read.mock.calls.length).toBeLessThanOrEqual(reads ?? 3 * Math.ceil(bytes.length / 4096));
  expect(read.mock.calls.every(call => call[3] <= 4096)).toBe(true);
  expect(storage.write.mock.calls.every(([, data]) => data.length <= 4096)).toBe(true);
  expect(release).toHaveBeenCalledOnce();
});

it("reads only the header without allocating pixel storage for metadata", async () => {
  const { fs, read, release, storage } = await fixture(8, 1000), signal = new AbortController().signal;
  await expect(withImageSource("/image.fits", fs, signal, source => readFitsFromSource(source, signal))).resolves.toMatchObject({ metadata: { width: 8, height: 1000 }, offset: 2880 });
  expect(read).toHaveBeenCalledOnce();
  expect(storage.allocate).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it("refuses one pixel over the caller's limit before allocating storage", async () => {
  const { fs, release, storage } = await fixture(1, 1217), signal = new AbortController().signal;
  await expect(withImageSource("/image.fits", fs, signal, source => decodeFitsToStorage(source, storage, signal, { limitInputPixels: 1216 }))).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it.each(["before", "during"])("honors cancellation %s decoding and releases the source", async when => {
  const { fs, release, storage } = await fixture(8, 1000), controller = new AbortController(), reason = new Error("cancel FITS decoding");
  if (when === "during") storage.write.mockImplementationOnce(async () => { controller.abort(reason); });
  await expect(withImageSource("/image.fits", fs, controller.signal, source => {
    if (when === "before") controller.abort(reason);
    return decodeFitsToStorage(source, storage, controller.signal);
  })).rejects.toBe(reason);
  expect(storage.write).toHaveBeenCalledTimes(when === "during" ? 1 : 0);
  expect(release).toHaveBeenCalledOnce();
});

it("validates the final revision after decoding cached pixels", async () => {
  const { fs, release, storage } = await fixture(1, 1216), signal = new AbortController().signal;
  const writer = await openFuseFile(fs, "/image.fits", { flag: "r", access: "write", writeOperation: "write" });
  onTestFinished(() => writer.release());
  storage.write.mockImplementationOnce(async () => { await fs.write!(writer.ino, writer.fh, 2880n, Uint8Array.of(42)); });
  await expect(withImageSource("/image.fits", fs, signal, source => decodeFitsToStorage(source, storage, signal))).rejects.toMatchObject({ code: "EAGAIN" });
  expect(release).toHaveBeenCalledOnce();
});

it("reports truncated rasters before allocating storage", async () => {
  const { fs, release, storage } = await fixture(1, 1217, fits(1, 1217).slice(0, 4096)), signal = new AbortController().signal;
  await expect(withImageSource("/image.fits", fs, signal, source => decodeFitsToStorage(source, storage, signal))).rejects.toThrow("Truncated FITS raster");
  expect(storage.allocate).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it("rejects short source reads during raster decoding", async () => {
  const { bytes, storage } = await fixture(1, 1217), signal = new AbortController().signal;
  const source = { size: bytes.length, async read(position: number, length: number) { return bytes.slice(position, position + length - (position >= 4096 ? 1 : 0)); } };
  await expect(decodeFitsToStorage(source, storage, signal)).rejects.toThrow("Truncated FITS");
  expect(storage.write).not.toHaveBeenCalled();
});

it("rejects unsupported sample depths before allocating storage", async () => {
  const bytes = fits(1, 1217);
  bytes.set(new TextEncoder().encode("BITPIX  =                   24".padEnd(80)), 80);
  const { fs, release, storage } = await fixture(1, 1217, bytes), signal = new AbortController().signal;
  await expect(withImageSource("/image.fits", fs, signal, source => decodeFitsToStorage(source, storage, signal))).rejects.toThrow("Unsupported FITS primary image layout");
  expect(storage.allocate).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledOnce();
});

it.each([
  { host: "immediate", when: "before" },
  { host: "immediate", when: "during" },
  { host: "timer", when: "before" },
  { host: "timer", when: "during" }
])("honors queued $host cancellation $when decoding with frozen clocks", async ({ host, when }) => {
  const { fs, release, storage } = await fixture(8, 1000);
  const controller = new AbortController(), reason = new Error("queued FITS cancellation");
  if (host === "timer") vi.stubGlobal("setImmediate", undefined);
  vi.spyOn(Date, "now").mockReturnValue(0);
  vi.spyOn(performance, "now").mockReturnValue(0);
  let cancellation: Promise<void> | undefined;
  if (when === "during") storage.write.mockImplementationOnce(async () => {
    cancellation = yieldEventLoop().then(() => controller.abort(reason));
  });
  await expect(withImageSource("/image.fits", fs, controller.signal, source => {
    if (when === "before") cancellation = yieldEventLoop().then(() => controller.abort(reason));
    return decodeFitsToStorage(source, storage, controller.signal);
  })).rejects.toBe(reason);
  await cancellation;
  const writtenPixels = storage.write.mock.calls.reduce((sum, [, data]) => sum + data.length / 4, 0);
  expect(writtenPixels).toBe(when === "before" ? 0 : 4096);
  expect(release).toHaveBeenCalledOnce();
});

it.each(["read", "write"])("preserves %s failure identity and releases the source", async operation => {
  const { fs, release, storage } = await fixture(8, 1000), signal = new AbortController().signal;
  const reason = new Error("FITS storage failure");
  await expect(withImageSource("/image.fits", fs, signal, source => {
    if (operation === "read") vi.spyOn(source, "read").mockRejectedValueOnce(reason);
    else storage.write.mockRejectedValueOnce(reason);
    return decodeFitsToStorage(source, storage, signal);
  })).rejects.toBe(reason);
  expect(release).toHaveBeenCalledOnce();
});
