import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import nativeSharp from "sharp";
import { encodeImage, type RgbaImage } from "./index.js";
import { encodeWebpFromStorage } from "./codecs/webp-storage.js";

function detail(alpha: boolean): RgbaImage {
  const width = 80, height = 9, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
    data.set([(x * 17 + y * 7) % 256, (x * 13 + y * 23) % 256, (x * 9 + y * 11) % 256,
      alpha ? 1 + (x * 7 + y * 11) % 255 : 255], (y * width + x) * 4);
  return { width, height, data, channels: 4, depth: "uchar", space: "srgb", hasAlpha: alpha, density: 72 };
}

// Decoded RGBA recorded with libwebp 1.3.2 cwebp -lossless -q Q -near_lossless Q.
// Its predictor preprocessing matches libwebp 1.2.2 used by ImageMagick.
const references = [
  [false, 45, "d2fda34df2fc34be3b5d1d320b9cb656465a249ddf7043f2191f811f016dbcac"],
  [false, 75, "4ecf4099179911fd39884a9faf35c5811c039e181a99c6f45d2d6fcf7349c785"],
  [true, 45, "f50f219ab9772674fc2970da284805fc4dc7755cc59e4b9003f912f71ff7ef4b"],
  [true, 75, "87c4f82029139d12b38311f6120dd2302da9700b5b7a00906051f55ed50d050c"]
] as const;

it.each(references)("matches native near-lossless pixels (alpha=%s, quality=%s)", async (alpha, quality, hash) => {
  const image = detail(alpha), options = { format: "webp" as const, lossless: true, quality, webpNearLossless: quality, webpExact: false };
  const encoded = encodeImage(image, options).data;
  const decoded = await nativeSharp(encoded).ensureAlpha().raw().toBuffer();
  expect(createHash("sha256").update(decoded).digest("hex")).toBe(hash);
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeWebpFromStorage({ ...image, position: 19 }, {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read(position, length) {
      expect(length).toBeLessThanOrEqual(4096);
      return image.data.subarray(position - 19, position - 19 + length);
    }
  }, new AbortController().signal, options)) {
    expect(chunk.length).toBeLessThanOrEqual(4096);
    chunks.push(chunk);
  }
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
});

it("keeps default lossless callers, quality 100, and exact predictive output pixel-exact", async () => {
  const image = detail(true);
  for (const options of [{ quality: 45 }, { webpNearLossless: 100 }, { webpNearLossless: 45, webpExact: true }]) {
    const encoded = encodeImage(image, { format: "webp", lossless: true, ...options }).data;
    expect(await nativeSharp(encoded).ensureAlpha().raw().toBuffer()).toEqual(Buffer.from(image.data));
  }
});

it("cancels preprocessing before output and bounds source reads", async () => {
  const image = detail(false), controller = new AbortController(), reason = new Error("cancel preprocessing");
  let reads = 0;
  const stream = encodeWebpFromStorage({ ...image, position: 0 }, {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read(position, length) {
      expect(length).toBeLessThanOrEqual(4096);
      if (++reads === 8) controller.abort(reason);
      return image.data.subarray(position, position + length);
    }
  }, controller.signal, { webpNearLossless: 45, webpExact: false });
  await expect(stream.next()).rejects.toBe(reason);
  expect(reads).toBe(8);
});

it.each([
  [65, 5, 0, "3fcb2ffcd8fe6d23b1e6375303c1b0fc1abadf1d39684f2a4ac55f67851defc4"],
  [65, 5, 45, "0afb400037b1cbea648da59685907f1827f11959d56c2c4390563a290abc6e8a"],
  [17, 17, 45, "9cabd2fef32121422280c09ed1db35bafb89756bc9909459eb46717c999594aa"]
] as const)("matches native direct preprocessing for %sx%s at quality %s", async (width, height, quality, hash) => {
  let random = 12345;
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => {
    random ^= random << 13; random ^= random >>> 17; random ^= random << 5;
    return i % 4 === 3 ? 255 : random & 255;
  });
  const image = { ...detail(false), width, height, data }, options = { format: "webp" as const, webpNearLossless: quality, webpExact: false };
  const encoded = encodeImage(image, options).data;
  expect(createHash("sha256").update(await nativeSharp(encoded).ensureAlpha().raw().toBuffer()).digest("hex")).toBe(hash);
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeWebpFromStorage({ ...image, position: 0 }, {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read(position, length) { return data.subarray(position, position + length); }
  }, new AbortController().signal, options)) chunks.push(chunk);
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
});

it("preprocesses animation frames independently without changing the input", async () => {
  const first = detail(false), second = detail(true), data = new Uint8Array([...first.data, ...second.data]);
  const image = { ...first, data, height: first.height * 2, pageHeight: first.height, hasAlpha: true, delay: [10, 20] };
  const output = encodeImage(image, { format: "webp", webpNearLossless: 45, webpExact: false }).data;
  const pixels = await nativeSharp(output, { animated: true }).ensureAlpha().raw().toBuffer();
  expect(createHash("sha256").update(pixels.subarray(0, first.data.length)).digest("hex")).toBe(references[0][2]);
  expect(createHash("sha256").update(pixels.subarray(first.data.length)).digest("hex")).toBe(references[2][2]);
  expect(data).toEqual(new Uint8Array([...first.data, ...second.data]));
});

it("matches native transparent-pixel cleanup before predictor selection", async () => {
  const width = 64, height = 48, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
    data.set([(x * 17 + y * 7) % 256, (x * 13 + y * 23) % 256, (x * 9 + y * 11) % 256,
      x % 7 === 0 ? 0 : (x * 5 + y * 11) % 256], (y * width + x) * 4);
  const encoded = encodeImage({ ...detail(true), width, height, data }, { format: "webp", webpNearLossless: 20, webpExact: false }).data;
  const decoded = await nativeSharp(encoded).ensureAlpha().raw().toBuffer();
  expect(createHash("sha256").update(decoded).digest("hex")).toBe("d26d15ae4f918ef412b761f1fb2c50c74cf0978b0c9bed81ee85041fb26fafbd");
});
