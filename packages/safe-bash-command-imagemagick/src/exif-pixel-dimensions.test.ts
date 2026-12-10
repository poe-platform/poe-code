import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow fixture with valid dimension tags and malformed secondary IFD offsets:
// https://github.com/python-pillow/Pillow/blob/9990410f002fe8e8667511e53f7454d71cb8fbda/Tests/images/exif-ifd-offset.jpg
// SHA256 cd17a4d8f09e9923c95afd5b25172bafc08ad6a8577dd9f5a0fd719c6c721794.
const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/exif-ifd-offset.jpg", import.meta.url)));
const dimensions = "exif:PixelXDimension=200\nexif:PixelYDimension=200\n";

for (const mode of ["sync", "buffered", "retained"] as const) {
  it(`enumerates native EXIF pixel dimensions in JPEG and PNG (${mode})`, async () => {
    const files = new Map([["/photo.jpg", jpeg]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/photo.jpg", jpeg);
    const input = mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files;
    const identify = (args: string[]) => mode === "sync" ? runIdentifyCliSync(args, files) : runIdentifyCli(args, input);
    const magick = (args: string[]) => mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, input);
    expect(await magick(["/photo.jpg", "-auto-orient", "/photo.png"]))
      .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const png = mode === "retained" ? await readFuseFile(filesystem, "/photo.png") : files.get("/photo.png")!;
    expect(decodeImage(png).data).toEqual(decodeImage(jpeg).data);

    for (const filename of ["/photo.jpg", "/photo.png"]) {
      for (const command of ["identify", "magick"]) {
        const run = (format: string) => command === "identify"
          ? identify(["-format", format, filename]) : magick([filename, "-format", format, "info:"]);
        expect(await run("%[exif:Pixel*]")).toEqual({ exitCode: 0, stdout: dimensions, stderr: "" });
        const all = await run("%[EXIF:*]");
        expect(all).toMatchObject({ exitCode: 0, stderr: "" });
        expect(all.stdout).toContain(dimensions);
        expect(all.stdout).not.toContain("exif:ExifImageWidth=");
        expect(all.stdout).not.toContain("exif:ExifImageLength=");
        expect(await run("%[exif:PixelXDimension]|%[EXIF:PIXELYDIMENSION]|%[exif:ExifImageWidth]|%[exif:ExifImageLength]"))
          .toEqual({ exitCode: 0, stdout: "200|200|200|200", stderr: "" });
        expect(await run("%[orientation]|%x|%y|%U"))
          .toEqual({ exitCode: 0, stdout: "TopLeft|200|200|PixelsPerCentimeter", stderr: "" });
      }
    }
  });
}
