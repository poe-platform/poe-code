import { expect, it, vi } from "vitest";
import { decodeGifImage, encodeGifImage } from "./gif.js";
import { encodeGifFromStorage } from "./gif-storage.js";
import type { RgbaImage } from "../ast.js";
import { defaultRuntime } from "@poe-code/compression";

// ImageMagick 7.1.2-37 Q16-HDRI: two 10x8 PAM grids morphed with count 2.
// Each frame has 80 exact colors; the animation has 320.
it.each([undefined, false])("preserves frame colors beyond one palette (globalPalette=%s)", async globalPalette => {
  const data = Uint8Array.from([30, 70, 110, 150].flatMap(g =>
    Array.from({ length: 80 }, (_, i) => [25 * (i % 10), g, 30 * Math.floor(i / 10), 255]).flat()));
  const image: RgbaImage = { width: 10, height: 32, pageHeight: 8, data, format: "pam", space: "srgb", channels: 4, hasAlpha: true, depth: "uchar", density: 72, delay: [70, 70, 70, 70], disposal: 0 };
  const storage = { allocate: vi.fn(), write: vi.fn(), read: vi.fn(async (offset: number, length: number) => data.slice(offset, offset + length)) };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeGifFromStorage({ ...image, position: 0 }, storage, new AbortController().signal, { globalPalette })) chunks.push(chunk);
  const bytes = encodeGifImage(image, { globalPalette });
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(bytes));
  expect(decodeGifImage(bytes, { animated: true })).toMatchObject({ data, delay: image.delay });
  for (let page = 0; page < 4; page++) {
    expect(decodeGifImage(bytes, { page, coalesce: false })).toMatchObject({ width: 10, height: 8, data: data.subarray(page * 320, (page + 1) * 320) });
  }
  expect(storage.allocate).not.toHaveBeenCalled();
  expect(storage.write).not.toHaveBeenCalled();
});

it("bounds retained animation reads and allocations and cancels at CPU checkpoints", async () => {
  const controller = new AbortController(), reason = new Error("cancel GIF palette");
  const image = { width: 256, height: 256, pageHeight: 128, position: 0, format: "pam", space: "srgb", channels: 4, hasAlpha: false, depth: "uchar", density: 72 } as const;
  const storage = {
    allocate: vi.fn(), write: vi.fn(),
    read: vi.fn(async (offset: number, length: number) => {
      expect(length).toBeLessThanOrEqual(4096);
      return Uint8Array.from({ length }, (_, i) => i % 4 === 3 ? 255 : i % 4 === 1 ? Math.floor(offset / (256 * 128 * 4)) * 150 : Math.floor((offset + i) / 4) % 256);
    })
  };
  const Original = Uint8Array;
  vi.stubGlobal("Uint8Array", new Proxy(Original, {
    construct(target, args) {
      const length = typeof args[0] === "number" ? args[0] : (args[0]?.length ?? 0);
      expect(length).toBeLessThanOrEqual(4096);
      return Reflect.construct(target, args);
    }
  }));
  const checkpoint = vi.spyOn(defaultRuntime, "yieldTurn").mockImplementation(async signal => signal?.throwIfAborted());
  try {
    const stream = encodeGifFromStorage(image, storage, controller.signal);
    expect((await stream.next()).done).toBe(false);
    expect(checkpoint).toHaveBeenCalled();
    checkpoint.mockImplementationOnce(async () => { controller.abort(reason); throw reason; });
    await expect((async () => { for await (const chunk of stream) expect(chunk.length).toBeLessThanOrEqual(4096); })()).rejects.toBe(reason);
    const reads = storage.read.mock.calls.length;
    await stream.next();
    expect(storage.read).toHaveBeenCalledTimes(reads);
    expect(storage.allocate).not.toHaveBeenCalled();
    expect(storage.write).not.toHaveBeenCalled();
  } finally {
    checkpoint.mockRestore();
    vi.unstubAllGlobals();
  }
});
