import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";

import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodeJpegImage } from "./jpeg.js";
import { decodeJpegToStorage } from "./jpeg-input-storage.js";
import cases from "./jpeg-upsampling-cases.json" with { type: "json" };

// Native ImageMagick 7 / libjpeg reference pixels, with jpegtran lossless progressive rewrites.
for (const fixture of cases) for (const mode of [undefined, true, false]) {
  it(`matches native chroma reconstruction for ${fixture.sampling}, fancy=${mode}`, async () => {
    const expected = Buffer.from(mode === false ? fixture.off : fixture.on, "base64");
    const options = mode === undefined ? {} : { jpegFancyUpsampling: mode };
    let baseline: Uint8Array | undefined;
    for (const kind of ["baseline", "progressive", "separate"] as const) {
      const bytes = Buffer.from(fixture[kind], "base64");
      const image = decodeJpegImage(bytes, options);
      expect(image.data).toEqual(new Uint8Array(expected));
      if (baseline) expect(image.data).toEqual(baseline);
      baseline = image.data;
      const signal = new AbortController().signal;
      const fixtureFs1 = createMemoryFuseFileSystem();
      onTestFinished(() => fixtureFs1.destroy());
      const storage = new PagedStorage({ fs: fixtureFs1, cwd: "/", env: {}, signal }, 1);
      try {
        const stored = await decodeJpegToStorage({ size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + length) }, storage, signal, options);
        expect(await storage.read(stored.position, image.data.length, { signal })).toEqual(image.data);
        expect(stored).toMatchObject({ width: 35, height: 35, jpegSamplingFactor: image.jpegSamplingFactor });
      } finally { await storage.close(); }
    }
  });
}

it("keeps wide spans and rolling strip boundaries consistent with progressive decoding", async () => {
  const { encodeJpegImage } = await import("./jpeg.js");
  const width = 1031, height = 257;
  const image = { width, height, data: Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 17 + Math.floor(i / (width * 4)) * 11) % 256), format: "raw" as const, space: "srgb" as const, channels: 3 as const, depth: "uchar" as const, density: 72, hasAlpha: false };
  const bytes = encodeJpegImage(image, { samplingFactor: "2x2,1x1,1x1", quality: 85 });
  const progressive = encodeJpegImage(image, { samplingFactor: "2x2,1x1,1x1", quality: 85, jpegProgressive: true });
  const decoded = decodeJpegImage(bytes);
  const expectedHash = createHash("sha256").update(decoded.data).digest("hex");
  expect(createHash("sha256").update(decodeJpegImage(progressive).data).digest("hex")).toBe(expectedHash);
  const signal = new AbortController().signal;
  const fixtureFs2 = createMemoryFuseFileSystem();
  onTestFinished(() => fixtureFs2.destroy());
  const storage = new PagedStorage({ fs: fixtureFs2, cwd: "/", env: {}, signal }, 1);
  try {
    const stored = await decodeJpegToStorage({ size: bytes.length, read: async (offset, length) => { expect(length).toBeLessThanOrEqual(4096); return bytes.slice(offset, offset + length); } }, storage, signal);
    const storedHash = createHash("sha256");
    for (let offset = 0; offset < decoded.data.length; offset += 4096) {
      const count = Math.min(4096, decoded.data.length - offset);
      storedHash.update(await storage.read(stored.position + offset, count, { signal }));
    }
    expect(storedHash.digest("hex")).toBe(expectedHash);
  } finally { await storage.close(); }
});
