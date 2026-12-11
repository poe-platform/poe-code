import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

const avif = readFileSync(new URL("./fixtures/image-ast/avif/mini.avif", import.meta.url));

  for (const command of ["identify", "magick"] as const) for (const ping of [false, true]) for (const subject of ["Mini Test", "Mini Edit"]) {
    it(`requires ping for compact AVIF ICC and XMP without decoding (${command}, sync, ping=${ping}, ${subject})`, async () => {
      const bytes = Buffer.from(avif);
      bytes.write(subject, bytes.indexOf("Mini Test"));
      const files = new Map([["/input.avif", bytes]]);

      const args = [...(command === "magick" ? ["identify"] : []), ...(ping ? ["-ping"] : []), "-format",
        "%m|%w|%h|%z|%[colorspace]|%[profiles]|%[icc:description]\\n", "/input.avif"];
      const sync = command === "magick" ? runMagickCliSync : runIdentifyCliSync;

      const result = sync(args, files);
      if (ping) expect(result).toEqual({ exitCode: 0,
        stdout: "AVIF|8|8|8|sRGB|icc,xmp|Nikon Adobe RGB 4.0.0.3000\n", stderr: "" });
      else {
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("no HEVC/AV1 decode delegate");
      }
    });
  }

  it(`rejects pixel conversion of the metadata-rich AVIF without replacing output (sync)`, async () => {
    const previous = Uint8Array.of(42), files = new Map<string, Uint8Array>([["/input.avif", avif], ["/out.png", previous]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = ["/input.avif", "/out.png"];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("no HEVC/AV1 decode delegate");
    expect(files.get("/out.png")).toEqual(previous);
    expect(await readFuseFile(filesystem, "/out.png")).toEqual(previous);
  });
