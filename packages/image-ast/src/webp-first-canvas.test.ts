import { expect, it } from "vitest";
import { decodeWebpImage } from "./codecs/webp.js";
import { decodeWebpToStorage } from "./codecs/webp-input-storage.js";

// Lossless webpmux animation; ImageMagick 7.1.2-37 expands only the first frame.
const input = Buffer.from("UklGRuIAAABXRUJQVlA4WAoAAAACAAAAEwAACwAAQU5JTQYAAAAAAAAAAgBBTk1GKAAAAAEAAAEAAAMAAAYAADIAAANWUDhMDwAAAC8DgAEABxD9j/4HIqL/AQBBTk1GKAAAAAMAAAEAAAMAAAYAAGQAAAFWUDhMDwAAAC8DgAEAB1DAiP4HIqL/AQBBTk1GKAAAAAUAAAEAAAMAAAYAAJYAAAFWUDhMDwAAAC8DgAEABxDR//4HIqL/AQBBTk1GJgAAAAcAAAEAAAMAAAYAAMgAAABWUDhMDgAAAC8DgAEABxAR/Q9ERP8D", "base64");

function backing() {
  const memory = new Uint8Array(256 * 1024);
  let end = 0;
  return { memory, storage: {
    allocate(length: number) { const position = end; end += length; expect(end).toBeLessThanOrEqual(memory.length); return position; },
    async read(position: number, length: number) { expect(length).toBeLessThanOrEqual(4096); return memory.slice(position, position + length); },
    async write(position: number, bytes: Uint8Array) { expect(bytes.length).toBeLessThanOrEqual(4096); memory.set(bytes, position); }
  } };
}

for (const retained of [false, true]) for (const alpha of [false, true]) for (const canvasWidth of [20, 2048])
it(`expands the first WebP frame and retains later rectangles (retained=${retained}, alpha=${alpha}, width=${canvasWidth})`, async () => {
  const bytes = Buffer.from(input);
  bytes.writeUIntLE(canvasWidth - 1, 24, 3);
  // VP8L alpha presence controls whether the zero-filled first canvas is transparent.
  if (alpha) { bytes[20]! |= 16; bytes[80]! |= 16; }
  const colors = [[255, 0, 0, 255], [0, 128, 0, 255], [0, 0, 255, 255], [0, 0, 0, 255]];
  for (let page = 0; page < 4; page++) {
    const { memory, storage } = backing();
    const image = retained
      ? await decodeWebpToStorage({ size: bytes.length, async read(at, length) { return bytes.subarray(at, at + length); } }, storage, new AbortController().signal, { page })
      : decodeWebpImage(bytes, { page });
    const width = page === 0 ? canvasWidth : 4, height = page === 0 ? 12 : 7;
    expect(image).toMatchObject({ width, height, hasAlpha: alpha && page === 0, disposal: page === 3 ? 1 : 2,
      virtualCanvas: { width: canvasWidth, height: 12, x: page === 0 ? 0 : 2 + page * 4, y: page === 0 ? 0 : 2 },
      delay: [50, 100, 150, 200], loop: 2 });
    const expected = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
      expected.set(page > 0 || x >= 2 && x < 6 && y >= 2 && y < 9 ? colors[page]! : [0, 0, 0, alpha ? 0 : 255], (y * width + x) * 4);
    expect("data" in image ? image.data : memory.slice(image.position, image.position + expected.length)).toEqual(expected);
  }
});

it("admits the virtual canvas before allocating the first WebP frame", async () => {
  const { storage } = backing();
  await expect(decodeWebpToStorage({ size: input.length, async read(at, length) { return input.subarray(at, at + length); } },
    { ...storage, allocate() { throw new Error("must reject before allocation"); } }, new AbortController().signal,
    { limitInputPixels: 239 })).rejects.toThrow("pixel limit");
});

it.each(["allocate", "read", "write"] as const)("propagates cancellation during canvas %s", async event => {
  const { storage } = backing(), controller = new AbortController(), reason = new Error("cancel canvas");
  let canvas = false;
  const cancel = () => { if (canvas) controller.abort(reason); };
  await expect(decodeWebpToStorage({ size: input.length, async read(at, length) { return input.subarray(at, at + length); } }, {
    allocate(length) { if (length === 20 * 12 * 4) canvas = true; const position = storage.allocate(length); if (event === "allocate") cancel(); return position; },
    async read(at, length) { if (event === "read") cancel(); return storage.read(at, length); },
    async write(at, bytes) { if (event === "write") cancel(); await storage.write(at, bytes); }
  }, controller.signal)).rejects.toBe(reason);
});
