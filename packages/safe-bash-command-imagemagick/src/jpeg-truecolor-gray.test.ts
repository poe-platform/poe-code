import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage, encodeImage } from "@poe-code/image-ast";
import jpeg from "jpeg-js";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli } from "./index.js";

// ImageMagick 7.1.2-35 coders/jpeg.c bypasses JCS_GRAYSCALE for TrueColor.
// Unforced single-channel PNG remains a one-component JPEG at every quality.
for (const retained of [false, true]) {
  it.each([25, 50, 75, 89, 90, 91, 100])(`honors TrueColor for grayscale PNG at quality %i (retained=${retained})`, async quality => {
    const width = 63, height = 47, data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const gray = 24 + x * 2 + y;
      data.set([gray, gray, gray, 255], (y * width + x) * 4);
    }
    const png = encodeImage({ width, height, data, format: "raw", space: "b-w", channels: 1,
      depth: "uchar", density: 72, hasAlpha: false }, { format: "png", pngColorType: 0 }).data;
    expect(png[25]).toBe(0);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["gray.png", png]]);
    await writeFuseFile(fs, "/gray.png", png);
    const io = retained ? { filesystem: fs, cwd: "/" } : files;
    for (const type of [undefined, "TrueColor", "TrueColorAlpha"]) {
      const result = await runConvertCli(["gray.png", ...(type ? ["-type", type] : []),
        "-quality", String(quality), "out.jpg"], io);
      expect(result.exitCode, result.stderr).toBe(0);
      const bytes = retained ? await readFuseFile(fs, "/out.jpg") : files.get("out.jpg")!;
      let components: number | undefined;
      for (let offset = 2; offset + 4 < bytes.length;) {
        const marker = bytes[offset + 1]!;
        if (marker === 0xc0 || marker === 0xc2) components = bytes[offset + 9];
        if (marker === 0xda) break;
        offset += 2 + bytes[offset + 2]! * 256 + bytes[offset + 3]!;
      }
      expect(components, type ?? "unforced").toBe(type ? 3 : 1);
      const decoded = jpeg.decode(bytes, { useTArray: true });
      expect([decoded.width, decoded.height]).toEqual([width, height]);
      let error = 0;
      for (let offset = 0; offset < data.length; offset += 4) {
        expect(decoded.data[offset + 1]).toBe(decoded.data[offset]);
        expect(decoded.data[offset + 2]).toBe(decoded.data[offset]);
        error += Math.abs(decoded.data[offset]! - data[offset]!);
      }
      expect(error / (width * height)).toBeLessThan(3);
      expect(decodeImage(bytes).channels).toBe(type ? 3 : 1);
    }
  });
}
