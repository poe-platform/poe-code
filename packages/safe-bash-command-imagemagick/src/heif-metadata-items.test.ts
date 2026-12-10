import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCli, runIdentifyCliSync, runMagickCli, runMagickCliSync } from "./index.js";

const avif = readFileSync(new URL("../../image-ast/src/fixtures/avif/cicp-car-small.avif", import.meta.url));
for (const mode of ["sync", "buffered", "retained"] as const) {
  for (const command of ["identify", "magick"] as const) {
    it(`identifies primary AVIF EXIF, ICC and XMP without decoding (${command}, ${mode})`, async () => {
      const files = new Map([["/input.avif", avif]]), filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/input.avif", avif);
      const args = [...(command === "magick" ? ["identify"] : []), "-ping", "-format",
        "%m %wx%h %[profiles]|%[icc:description]|%[exif:PixelXDimension]|%[xmp:CreateDate]\\n", "/input.avif"];
      const sync = command === "magick" ? runMagickCliSync : runIdentifyCliSync;
      const async = command === "magick" ? runMagickCli : runIdentifyCli;
      const result = mode === "sync" ? sync(args, files) : await async(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
      expect(result).toEqual({ exitCode: 0,
        stdout: "AVIF 640x360 exif,icc,xmp|RGB_D65_202_Rel_PeQ|640|2026-05-15T12:14:17.469Z\n", stderr: "" });
    });
  }
}

for (const mode of ["sync", "buffered", "retained"] as const) {
  it(`rejects pixel conversion of the metadata-rich AVIF without replacing output (${mode})`, async () => {
    const previous = Uint8Array.of(42), files = new Map<string, Uint8Array>([["/input.avif", avif], ["/out.png", previous]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = ["/input.avif", "/out.png"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("no HEVC/AV1 decode delegate");
    expect(files.get("/out.png")).toEqual(previous);
    expect(await readFuseFile(filesystem, "/out.png")).toEqual(previous);
  });
}
