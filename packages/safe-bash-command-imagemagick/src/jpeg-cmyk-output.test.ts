import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import jpeg from "jpeg-js";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCli } from "./index.js";

for (const retained of [false, true]) for (const progressive of [false, true]) {
  it(`encodes four CMYK components, retained=${retained}, progressive=${progressive}`, async () => {
    const width = 128, height = 96, data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      data.set([(x * 17 + y * 7) % 256, (x * 13 + y * 23) % 256, (x * 9 + y * 11) % 256, 255], (y * width + x) * 4);
    }
    const png = encodeImage({ width, height, data, format: "raw", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["grid.png", png]]);
    await writeFuseFile(fs, "/grid.png", png);
    const result = await runConvertCli(["grid.png", "-colorspace", "CMYK", "-quality", "100", "-interlace", progressive ? "Plane" : "None", "-define", "jpeg:optimize-coding=true", "-define", "jpeg:restart-interval=2", "out.jpg"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode, result.stderr).toBe(0);
    const bytes = retained ? await readFuseFile(fs, "/out.jpg") : files.get("out.jpg")!;
    expect(decodeImage(bytes)).toMatchObject({ width, height, space: "cmyk", channels: 4 });
    const decoded = jpeg.decode(bytes, { useTArray: true });
    let error = 0;
    for (let i = 0; i < data.length; i++) error += Math.abs(decoded.data[i]! - data[i]!);
    expect(error / data.length).toBeLessThan(2);
    const reverted = await runConvertCli(["grid.png", "-colorspace", "CMYK", "-colorspace", "sRGB", "rgb.jpg"], files);
    expect(reverted.exitCode, reverted.stderr).toBe(0);
    expect(decodeImage(files.get("rgb.jpg")!)).toMatchObject({ channels: 3, space: "srgb" });
  });
}

it("reports four channels from the direct encoder", () => {
  const encoded = encodeImage({ width: 1, height: 1, data: new Uint8Array([80, 120, 160, 255]), format: "raw", space: "cmyk", channels: 4, depth: "uchar", density: 72, hasAlpha: false }, { format: "jpeg", quality: 100 });
  expect(encoded.channels).toBe(4);
  const decoded = jpeg.decode(encoded.data).data;
  for (const [index, value] of [80, 120, 160, 255].entries()) expect(Math.abs(decoded[index]! - value)).toBeLessThanOrEqual(1);
});

// ImageMagick 7.1.2-35 read these exact bytes as 17x9 CMYK; all decoded
// RGB samples were within four levels of [80, 120, 160].
// The portable decoder does not support arithmetic JPEG.
const nativeAccepted: Record<string, string> = {
  "false false": "0bc76c72a3dc9f6585c37c87b844fa5f98c9cdf0866c5df30477b39ef638d9a2",
  "false true": "b0ff2052663e9f3cf6c0dde0abcf572499af3cb453a743f32d87062a1950bd0a",
  "true false": "263ab3dc5f09d91961eaf4ee70b2a5f750bfc3e9ce6f762a4551a4247cb46382",
  "true true": "8a2aa9aa97a81d587d51df00bc8e5db4b1a961465f3c69852d7bf87cbe580e55"
};
for (const progressive of [false, true]) for (const arithmetic of [false, true]) {
  it(`reads recorded CMYK output expectations, progressive=${progressive}, arithmetic=${arithmetic}`, async () => {
    const files = new Map<string, Uint8Array>();
    const result = await runConvertCli(["-size", "17x9", "xc:#5078a0", "-colorspace", "CMYK", "-define", "jpeg:optimize-coding=false", "-interlace", progressive ? "Plane" : "None", "-define", `jpeg:arithmetic-coding=${arithmetic}`, "-define", "jpeg:restart-interval=2", "out.jpg"], files);
    expect(result.exitCode, result.stderr).toBe(0);
    const input = files.get("out.jpg")!;
    expect(createHash("sha256").update(input).digest("hex")).toBe(nativeAccepted[`${progressive} ${arithmetic}`]);
    if (arithmetic) return;
    const decoded = decodeImage(input);
    expect(decoded).toMatchObject({ width: 17, height: 9, space: "cmyk", channels: 4 });
    expect(decoded.data.length).toBe(17 * 9 * 4);
    for (let i = 0; i < decoded.data.length; i++) expect(Math.abs(decoded.data[i]! - [80, 120, 160, 255][i % 4]!)).toBeLessThanOrEqual(4);
  });
}
