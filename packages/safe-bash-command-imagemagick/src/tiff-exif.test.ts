import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { onTestFinished, expect, it } from "vitest";

import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { runMagickCli, runMagickCliSync } from "./index.js";

const original = readFileSync(new URL("../../image-ast/src/fixtures/tiff/custom-dir-exif-gps.tiff", import.meta.url));
const format = "%[exif:DateTimeOriginal]|%[exif:LensModel]|%[exif:GPSDateStamp]|%[exif:GPSLatitudeRef]";
const expected = "N13-String-13_ttttt|N75-String-75_ttttttttttttttttttttttttttttt|2012:11:04|N";
for (const type of [13, 4]) for (const mode of ["sync", "buffered", "retained"] as const) {
  it(`preserves TIFF EXIF/GPS on inspection and PNG conversion (${type}, ${mode})`, async () => {
    const bytes = new Uint8Array(original), view = new DataView(bytes.buffer);
    view.setUint16(232, type, true); view.setUint16(244, type, true);
    const files = new Map([["/in.tif", bytes]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.tif", bytes);
    const run = (args: string[]) => mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    for (const ping of [false, true]) {
      expect(await run(["identify", ...(ping ? ["-ping"] : []), "-format", format, "/in.tif"]))
        .toMatchObject({ exitCode: 0, stderr: "", stdout: expected });
    }
    const verbose = await run(["identify", "-verbose", "/in.tif"]);
    expect(verbose.stdout).toContain("exif:GPSDateStamp: 2012:11:04");
    expect(await run(["/in.tif", "/out.png"])).toMatchObject({ exitCode: 0, stderr: "" });
    expect(await run(["identify", "-format", format, "/out.png"]))
      .toMatchObject({ exitCode: 0, stderr: "", stdout: expected });
    const output = mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
    const inputImage = decodeImage(bytes), outputImage = decodeImage(output);
    expect(outputImage.data).toEqual(Uint8Array.of(0, 127, 255, 255));
    const control = new Uint8Array(bytes), controlView = new DataView(control.buffer);
    controlView.setUint16(230, 65000, true); controlView.setUint16(242, 65001, true);
    const controlImage = decodeImage(control);
    expect(inputImage.data).toEqual(controlImage.data);
    expect(inputImage.resolution).toEqual(controlImage.resolution);
    expect(inputImage.properties).toEqual(controlImage.properties);
    expect(outputImage.resolution).toEqual(decodeImage(encodeImage(controlImage, { format: "png" }).data).resolution);
    const native = spawnSync(process.env.IMAGEMAGICK_TEST_BINARY ?? "magick", ["identify", "-format", format, "-"], { input: output, encoding: "utf8" });
    expect(native.status, native.stderr).toBe(0);
    expect(native.stdout).toBe(expected);
  });
}
