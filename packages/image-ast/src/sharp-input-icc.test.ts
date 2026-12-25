import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import profiles from "./fixtures/input-icc.json";
import sharp from "./sharp.js";
import { decodePngImage, encodePngImage } from "./codecs/png.js";
import { createInputIccImageTransform } from "./ops/icc.js";

// CC0 compact profiles from libvips 8.17.3. Recorded Sharp 0.34.5 native/WASM
// vectors: P3 storage and default sRGB output from the same six-pixel image.
const stored = [202, 45, 36, 101, 217, 68, 11, 20, 211, 122, 130, 139, 22, 30, 39, 228, 220, 211];
const converted = [220, 8, 19, 11, 220, 19, 9, 20, 220, 120, 130, 140, 20, 30, 40, 230, 220, 210];
const alpha = [0, 64, 128, 192, 254, 255];
function input(profile?: Uint8Array, hasAlpha = false) {
  return encodePngImage({ width: 3, height: 2, format: "png", space: "srgb", depth: "uchar", density: 72,
    channels: hasAlpha ? 4 : 3, hasAlpha, orientation: 6, icc: profile,
    data: Uint8Array.from(stored.flatMap((_, index) => index % 3 ? [] : [...stored.slice(index, index + 3), hasAlpha ? alpha[index / 3]! : 255])) });
}

for (const route of ["sync", "buffer", "stream", "file"] as const) {
  for (const profile of ["p3", "srgb"] as const) {
    for (const ignoreIcc of [undefined, false, true]) {
      it(`decodes embedded ${profile}, ignoreIcc=${ignoreIcc}, ${route}`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const bytes = input(Buffer.from(profiles[profile], "base64"));
        if (route === "file") await writeFuseFile(fs, "/input.png", bytes);
        const image = sharp(route === "file" ? "/input.png" : bytes,
          { ignoreIcc, ...(route === "file" || route === "stream" ? { filesystem: fs, workingDirectory: "/" } : {}) }).raw();
        onTestFinished(() => image.dispose());
        let output: Uint8Array;
        if (route === "sync") output = image.toBufferSync();
        else if (route === "stream") {
          const parts: Uint8Array[] = [];
          for await (const part of image.readable) parts.push(part);
          output = Buffer.concat(parts);
        } else if (route === "file") {
          await image.toFile("/output.raw");
          output = await readFuseFile(fs, "/output.raw");
        } else output = await image.toBuffer();
        const expected = profile === "p3" && !ignoreIcc ? converted : stored;
        expect(output.length).toBe(expected.length);
        // LittleCMS uses fixed-point curve interpolation; our shared engine
        // evaluates the curves directly, differing by at most one code value.
        expect(Math.max(...output.map((value, index) => Math.abs(value - expected[index]!)))).toBeLessThanOrEqual(profile === "p3" && !ignoreIcc ? 1 : 0);
      });
    }
  }
}

it("converts before ensureAlpha and preserves existing alpha and orientation", async () => {
  for (const hasAlpha of [false, true]) {
    const image = sharp(input(Buffer.from(profiles.p3, "base64"), hasAlpha)).autoOrient().ensureAlpha().png();
    onTestFinished(() => image.dispose());
    const decoded = decodePngImage(await image.toBuffer());
    expect([decoded.width, decoded.height]).toEqual([2, 3]);
    const order = [3, 0, 4, 1, 5, 2];
    expect([...decoded.data].filter((_, index) => index % 4 === 3)).toEqual(order.map(index => hasAlpha ? alpha[index] : 255));
    for (const [pixel, original] of order.entries()) {
      for (let channel = 0; channel < 3; channel++) expect(Math.abs(decoded.data[pixel * 4 + channel]! - converted[original * 3 + channel]!)).toBeLessThanOrEqual(1);
    }
  }
});

it("retains P3 samples and the original profile when explicitly keeping ICC", async () => {
  const profile = Buffer.from(profiles.p3, "base64");
  const image = sharp(input(profile)).keepIccProfile().png();
  onTestFinished(() => image.dispose());
  const decoded = decodePngImage(await image.toBuffer());
  expect(decoded.icc).toEqual(new Uint8Array(profile));
  expect([...decoded.data].filter((_, index) => index % 4 !== 3)).toEqual(stored);
});

it("leaves untagged, malformed and unsupported profiles unchanged", async () => {
  const malformed = Buffer.from(profiles.p3, "base64");
  malformed.writeUInt32BE(0xffffffff, 128);
  const invalidOffset = Buffer.from(profiles.p3, "base64");
  invalidOffset.writeUInt32BE(0xffffffff, 136);
  const unsupported = Buffer.from(profiles.p3, "base64");
  unsupported.write("Lab ", 20);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const profile of [undefined, malformed, invalidOffset, unsupported]) {
    expect(createInputIccImageTransform({ icc: profile })).toBeUndefined();
    const image = sharp(input(profile), { filesystem: fs, workingDirectory: "/" }).raw();
    onTestFinished(() => image.dispose());
    expect([...image.toBufferSync()]).toEqual(stored);
    await image.toFile("/out.raw");
    expect([...await readFuseFile(fs, "/out.raw")]).toEqual(stored);
  }
  expect(createInputIccImageTransform({ icc: new Uint8Array(16 * 1024 * 1024 + 1) })).toBeUndefined();
});

it("converts 16-bit P3 samples and preserves alpha through retained storage", async () => {
  const data16 = Uint16Array.from(stored.flatMap((_, index) => index % 3 ? [] : [...stored.slice(index, index + 3).map(value => value * 257), 12345]));
  const bytes = encodePngImage({ width: 3, height: 2, data: Uint8Array.from(data16, value => Math.round(value / 257)),
    data16, hasAlpha: true, channels: 4, space: "srgb", depth: "ushort", icc: Buffer.from(profiles.p3, "base64") }, { pngBitDepth: 16 });
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const image = sharp(bytes, { filesystem: fs, workingDirectory: "/" }).png();
  onTestFinished(() => image.dispose());
  const sync = decodePngImage(image.toBufferSync());
  await image.toFile("/out.png");
  const retained = decodePngImage(await readFuseFile(fs, "/out.png"));
  expect(retained.data16).toEqual(sync.data16);
  expect([...retained.data16!].filter((_, index) => index % 4 === 3)).toEqual(Array(6).fill(12345));
  const colors = [...retained.data16!].filter((_, index) => index % 4 !== 3);
  expect(Math.max(...colors.map((value, index) => Math.abs(Math.round(value / 257) - converted[index]!)))).toBeLessThanOrEqual(1);
});
