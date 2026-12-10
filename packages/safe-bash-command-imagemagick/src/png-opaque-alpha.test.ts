import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";

import { runConvertCli } from "./index.js";

// More than 256 colors keeps automatic output in truecolor instead of a palette.
const width = 64, height = 32;
const pixels = Uint8Array.from({ length: width * height * 4 }, (_, index) => {
  const pixel = Math.floor(index / 4);
  return [pixel % width * 4, Math.floor(pixel / width) * 8, 123, 255][index % 4]!;
});
const source = encodeImage({ width, height, data: pixels, format: "png", space: "srgb", channels: 3, hasAlpha: false, depth: "uchar", density: 72 }, { format: "png" }).data;

for (const retained of [false, true]) {
  it.each([
    { name: "alpha set", args: ["-alpha", "set"], output: "/output.png", alpha: true },
    { name: "TrueColorAlpha", args: ["-type", "TrueColorAlpha"], output: "/output.png", alpha: true },
    { name: "resized active alpha", args: ["-alpha", "on", "-resize", "50%"], output: "/output.png", alpha: true },
    { name: "flattened RGBA overlay", args: ["(", "-size", "64x32", "xc:#0000ff80", ")", "-background", "red", "-flatten"], output: "/output.png", alpha: true },
    { name: "PNG32 control", args: ["-alpha", "set"], output: "PNG32:/output.png", alpha: true },
    { name: "explicit RGBA control", args: ["-alpha", "set", "-define", "png:color-type=6"], output: "/output.png", alpha: true },
    { name: "TIFF control", args: ["-alpha", "set"], output: "/output.tif", alpha: true },
    { name: "inactive alpha", args: ["-alpha", "set", "-alpha", "off"], output: "/output.png", alpha: false },
    { name: "PNG24 override", args: ["-alpha", "set"], output: "PNG24:/output.png", alpha: false },
    { name: "explicit RGB override", args: ["-alpha", "set", "-define", "png:color-type=2"], output: "/output.png", alpha: false },
  ])(`preserves opaque alpha activation for $name, retained=${retained}`, async ({ args, output, alpha }) => {
    const files = new Map([["/input.png", source]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", source);
    expect(await runConvertCli(["/input.png", ...args, output], retained ? { filesystem: fs, cwd: "/" } : files))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const path = output.slice(output.indexOf("/"));
    const bytes = retained ? await readFuseFile(fs, path) : files.get(path)!;
    if (path.endsWith(".png")) expect(bytes[25]).toBe(alpha ? 6 : 2);
    const image = decodeImage(bytes);
    expect(image.hasAlpha).toBe(alpha);
    expect(image.channels).toBe(alpha ? 4 : 3);
    expect(image.data.every((value, index) => index % 4 !== 3 || value === 255)).toBe(true);
    if (args.length === 2) expect(image.data).toEqual(pixels);
  });
}

for (const retained of [false, true]) {
  it.each([
    { colors: 256, depth: 8, gray: false, type: 3 },
    { colors: 257, depth: 8, gray: false, type: 6 },
    { colors: 256, depth: 16, gray: false, type: 2 },
    { colors: 257, depth: 16, gray: false, type: 6 },
    { colors: 256, depth: 16, gray: true, type: 0 },
    { colors: 257, depth: 16, gray: true, type: 4 },
  ])(`matches native opaque-alpha palette selection for $colors colors, depth=$depth, gray=$gray, retained=${retained}`, async ({ colors, depth, gray, type }) => {
    const data16 = depth === 16 ? Uint16Array.from({ length: colors * 4 }, (_, index) => {
      const pixel = Math.floor(index / 4);
      return [pixel, gray ? pixel : 0, gray ? pixel : 123, 65535][index % 4]!;
    }) : undefined;
    const data = data16 ? Uint8Array.from(data16, value => Math.round(value / 257)) : pixels.slice(0, colors * 4);
    const input = encodeImage({ width: colors, height: 1, data, ...(data16 ? { data16 } : {}), format: "png", space: gray ? "b-w" : "srgb", channels: gray ? 1 : 3, hasAlpha: false, depth: data16 ? "ushort" : "uchar", density: 72 }, { format: "png" }).data;
    const files = new Map([["/input.png", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", input);
    expect(await runConvertCli(["/input.png", "-alpha", "set", "-write", "/output.png", "null:"], retained ? { filesystem: fs, cwd: "/" } : files))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const bytes = retained ? await readFuseFile(fs, "/output.png") : files.get("/output.png")!;
    expect(Array.from(bytes.slice(24, 26))).toEqual([depth, type]);
    const image = decodeImage(bytes);
    expect(image.hasAlpha).toBe(colors > 256);
    expect(image.data16 ?? image.data).toEqual(data16 ?? data);
  });
}
