import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

const avif = readFileSync(new URL("./fixtures/image-ast/avif/mini.avif", import.meta.url));

  for (const command of ["identify", "magick"] as const) for (const ping of [false, true]) for (const subject of ["Mini Test", "Mini Edit"]) {
    it(`reads compact AVIF ICC and XMP (${command}, sync, ping=${ping}, ${subject})`, async () => {
      const bytes = Buffer.from(avif);
      bytes.write(subject, bytes.indexOf("Mini Test"));
      const files = new Map([["/input.avif", bytes]]);

      const args = [...(command === "magick" ? ["identify"] : []), ...(ping ? ["-ping"] : []), "-format",
        "%m|%w|%h|%z|%[colorspace]|%[profiles]|%[icc:description]\\n", "/input.avif"];
      const sync = command === "magick" ? runMagickCliSync : runIdentifyCliSync;

      const result = sync(args, files);
      expect(result).toEqual({ exitCode: 0,
        stdout: "AVIF|8|8|8|sRGB|icc,xmp|Nikon Adobe RGB 4.0.0.3000\n", stderr: "" });
    });
  }

  it(`converts metadata-rich AVIF pixels (sync)`, async () => {
    const previous = Uint8Array.of(42), files = new Map<string, Uint8Array>([["/input.avif", avif], ["/out.png", previous]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = ["/input.avif", "PNG24:/out.png"];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(decodeImage(files.get("/out.png")!)).toMatchObject({ format: "png", width: 8, height: 8 });
    expect(await readFuseFile(filesystem, "/out.png")).toEqual(previous);
  });
