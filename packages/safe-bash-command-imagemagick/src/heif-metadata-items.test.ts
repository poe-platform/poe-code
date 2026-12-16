import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

const avif = readFileSync(new URL("./fixtures/image-ast/avif/cicp-car-small.avif", import.meta.url));

  for (const command of ["identify", "magick"] as const) {
    it(`identifies primary AVIF EXIF, ICC and XMP without decoding (${command}, sync)`, async () => {
      const files = new Map([["/input.avif", avif]]);

      const args = [...(command === "magick" ? ["identify"] : []), "-ping", "-format",
        "%m %wx%h %[profiles]|%[icc:description]|%[exif:PixelXDimension]|%[xmp:CreateDate]\\n", "/input.avif"];
      const sync = command === "magick" ? runMagickCliSync : runIdentifyCliSync;

      const result = sync(args, files);
      expect(result).toEqual({ exitCode: 0,
        stdout: "AVIF 640x360 exif,icc,xmp|RGB_D65_202_Rel_PeQ|640|2026-05-15T12:14:17.469Z\n", stderr: "" });
    });
  }

  it(`converts metadata-rich AVIF pixels (sync)`, async () => {
    const previous = Uint8Array.of(42), files = new Map<string, Uint8Array>([["/input.avif", avif], ["/out.png", previous]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = ["/input.avif", "/out.png"];
    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(decodeImage(files.get("/out.png")!)).toMatchObject({ format: "png", width: 640, height: 360 });
    expect(await readFuseFile(filesystem, "/out.png")).toEqual(previous);
  });
