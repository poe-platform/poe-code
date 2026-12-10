import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { spawnSync } from "node:child_process";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runCompositeCli, runMagickCli } from "./index.js";

const nativeAvailable = spawnSync("magick", ["-version"]).status === 0;

// ImageMagick 7.1.2-32 RGBA references, including transparent alpha boundaries.
for (const retained of [false, true]) {
  for (const composite of [false, true]) {
    it.each([
      { sourceAlpha: 128, destinationAlpha: 102, expected: [114, 37, 131, 179] },
      { sourceAlpha: 255, destinationAlpha: 255, expected: [70, 0, 166, 255] },
      { sourceAlpha: 0, destinationAlpha: 102, expected: [30, 100, 220, 102] },
      { sourceAlpha: 128, destinationAlpha: 0, expected: [200, 20, 50, 128] },
      { sourceAlpha: 0, destinationAlpha: 0, expected: [0, 0, 0, 0] },
      { sourceAlpha: 255, destinationAlpha: 255, source: [255, 0, 128], destination: [0, 255, 128], expected: [255, 0, 129, 255] },
      { sourceAlpha: 255, destinationAlpha: 255, source: [0, 255, 127], destination: [255, 0, 128], expected: [0, 255, 128, 255] },
    ])(`VividLight retained=${retained} composite=${composite} alpha=$sourceAlpha/$destinationAlpha matches native`, async ({ sourceAlpha, destinationAlpha, source = [200, 20, 50], destination = [30, 100, 220], expected }) => {
      const files = new Map<string, Uint8Array>();
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      for (const [path, pixels] of [
        ["/overlay.png", [...source, sourceAlpha]],
        ["/base.png", [...destination, destinationAlpha]],
      ] as const) {
        const bytes = await sharp(new Uint8Array(pixels), { raw: { width: 1, height: 1, channels: 4 } }).png().toBuffer();
        files.set(path, bytes);
        await writeFuseFile(fs, path, bytes);
      }
      const input = retained ? { filesystem: fs, cwd: "/" } : files;
      const result = composite
        ? await runCompositeCli(["-compose", "VividLight", "/overlay.png", "/base.png", "/out.png"], input)
        : await runMagickCli(["/base.png", "/overlay.png", "-compose", "VividLight", "-composite", "/out.png"], input);
      expect(result.exitCode).toBe(0);
      const output = decodeImage(retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!);
      expect(Array.from(output.data)).toEqual(expected);
      if (nativeAvailable && composite && !retained) {
        const inputs = ["/overlay.png", "/base.png"].map(path => `inline:data:image/png;base64,${Buffer.from(files.get(path)!).toString("base64")}`);
        const native = spawnSync("magick", ["composite", "-compose", "VividLight", ...inputs, "png:-"]);
        expect(native.status).toBe(0);
        expect([...decodeImage(native.stdout).data]).toEqual(expected);
      }
    });
  }
}
