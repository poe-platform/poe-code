import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast";

import { runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow's broken_exif_dpi.jpg at 9990410f002fe8e8667511e53f7454d71cb8fbda:
// https://github.com/python-pillow/Pillow/blob/9990410f002fe8e8667511e53f7454d71cb8fbda/Tests/images/broken_exif_dpi.jpg
// SHA256 e23a0449e79fade2f9daa3867d751cebb8079f1ec7d9f0fc17fbc29c4d0bae64.
// Native ImageMagick: 72|72|PixelsPerInch despite ASCII X/YResolution tags.
const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/broken-exif-dpi.jpg", import.meta.url)));

it("decodes the original JPEG without inventing stored resolution or changing pixels", () => {
  const metadata = readImageMetadata(jpeg), image = decodeImage(jpeg);
  for (const decoded of [metadata, image]) {
    expect(decoded).toMatchObject({ width: 100, height: 100, density: 72, magickUnits: "inch" });
    expect(decoded.resolution).toBeUndefined();
  }
  const withoutExif = new Uint8Array([...jpeg.subarray(0, 20), ...jpeg.subarray(6938)]);
  expect(image.data).toEqual(decodeImage(withoutExif).data);
  expect(readImageMetadata(withoutExif).resolution).toBeUndefined();
  expect(readImageMetadata(withoutExif).magickUnits).toBeUndefined();
});

for (const mode of ["sync", "buffered", "retained"] as const) {
  it(`reports EXIF units with malformed axes in identify and conversion (${mode})`, async () => {
    const files = new Map([["/photo.jpg", jpeg]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/photo.jpg", jpeg);
    const input = mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files;
    const identify = (args: string[]) => mode === "sync" ? runIdentifyCliSync(args, files) : runIdentifyCli(args, input);
    const magick = (args: string[]) => mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, input);
    const format = "%x|%y|%U|%[units]|%[resolution.x]|%[resolution.y]";
    const expected = { exitCode: 0, stdout: "72|72|PixelsPerInch|PixelsPerInch|0|0", stderr: "" };
    expect(await identify(["-format", format, "/photo.jpg"])).toEqual(expected);
    expect(await magick(["/photo.jpg", "-format", format, "info:"])).toEqual(expected);
    const verbose = await identify(["-verbose", "/photo.jpg"]);
    expect(verbose).toMatchObject({ exitCode: 0, stderr: "" });
    expect(verbose.stdout).toContain("Units: PixelsPerInch");
    expect(await identify(["-format", "%[EXIF:XResolution]|%[EXIF:YResolution]|%[EXIF:ResolutionUnit]", "/photo.jpg"]))
      .toEqual({ exitCode: 0, stdout: "300300.|300.|2", stderr: "" });
    expect(await magick(["/photo.jpg", "-units", "PixelsPerCentimeter", "-format", "%x|%y|%U", "info:"]))
      .toEqual({ exitCode: 0, stdout: "28.346456692913385|28.346456692913385|PixelsPerCentimeter", stderr: "" });
  });
}
