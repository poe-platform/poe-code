import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage, decodeImage } from "@poe-code/image-ast";

import { runConvertCli } from "./index.js";
import nativeCases from "./jpeg-dct-fixtures.json" with { type: "json" };

const width = 8, height = 8;
const data = new Uint8Array(width * height * 4);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  data.set([(x * 37 + y * 19) % 256, (x * 73 + y * 11) % 256, (x * 13 + y * 97) % 256, 255], (y * width + x) * 4);
}
const png = encodeImage({ width, height, data, format: "raw", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;

// Recorded ImageMagick 7.1.2-35 Q16-HDRI, quality 92, sampling 1x1.
// Decode both JPEGs identically so decoder changes cannot invalidate hashes.
for (const retained of [false, true]) for (const progressive of [false, true]) {
  it(`honors JPEG DCT methods on writes and final output, retained=${retained}, progressive=${progressive}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["grid.png", png]]);
    await writeFuseFile(fs, "/grid.png", png);
    const result = await runConvertCli(["grid.png", "-quality", "92", "-sampling-factor", "1x1", "-interlace", progressive ? "Plane" : "None", "-define", "jpeg:dct-method=integer", "-write", "integer.jpg", "-define", "jpeg:dct-method=float", "-write", "float.jpg", "-define", "jpeg:dct-method=fastest", "-write", "fastest.jpg", "+define", "jpeg:dct-method", "-write", "default.jpg", "-define", "jpeg:dct-method=integer", "final.jpg"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode, result.stderr).toBe(0);
    const [integer, float, fastest, defaultBytes, finalBytes] = await Promise.all(["integer.jpg", "float.jpg", "fastest.jpg", "default.jpg", "final.jpg"].map(path => retained ? readFuseFile(fs, `/${path}`) : files.get(path)!));
    expect(integer).not.toEqual(fastest);
    expect(float).not.toEqual(fastest);
    expect(float).not.toEqual(integer);
    expect(defaultBytes).toEqual(fastest);
    expect(finalBytes).toEqual(integer);
    for (const [index, bytes] of [integer, float, fastest].entries()) {
      expect(decodeImage(bytes!).data).toEqual(decodeImage(Buffer.from(nativeCases[index]!.jpeg, "base64")).data);
    }
  });
}
