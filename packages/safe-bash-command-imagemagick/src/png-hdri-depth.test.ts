import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import {decodeImage, encodeImage} from "@poe-code/image-ast";

import {runConvertCli, runConvertCliSync} from "./index.js";

// ImageMagick 7.1.2-36 Q16-HDRI chooses PNG layout before clipping HDRI samples.
for (const mode of ["buffered", "retained", "sync"] as const) {
  it.each([
    [["-brightness-contrast", "20:0"], 16, 4],
    [["-brightness-contrast", "100"], 16, 6],
    [["-brightness-contrast", "20:0", "-clamp"], 1, 0],
    [["-brightness-contrast", "100", "-clamp"], 1, 0],
    [["-brightness-contrast", "20:0", "-depth", "8"], 1, 0],
    [["-brightness-contrast", "20:0", "-depth", "8", "-define", "png:bit-depth=8"], 8, 0],
    [["-brightness-contrast", "20:0", "-depth", "16"], 16, 4],
  ] as const)(`${mode}: preserves native PNG layout for %j`, async (operation, depth, color) => {
    const samples = Uint16Array.of(16385, 24001, 40961, 32769);
    const input = encodeImage({width: 1, height: 1, data: Uint8Array.from(samples, v => Math.round(v / 257)),
      data16: samples, format: "png", space: "srgb", channels: 4, depth: "ushort", density: 72, hasAlpha: true},
    {format: "png", pngCoder: "png64"}).data;
    const files = new Map([["/in.png", input]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", input);
    const args = ["/in.png", ...operation, "/out.png"];
    const result = mode === "sync" ? runConvertCliSync(args, files)
      : await runConvertCli(args, mode === "retained" ? {filesystem: fs, cwd: "/"} : files);
    expect(result).toEqual({exitCode: 0, stdout: "", stderr: ""});
    const output = mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
    expect([output[24], output[25]]).toEqual([depth, color]);
    const decoded = decodeImage(output);
    expect(decoded.data).toEqual(Uint8Array.of(255, 255, 255, 255));
    if (depth === 16) expect(decoded.data16).toEqual(Uint16Array.of(65535, 65535, 65535, 65535));
  });
}
