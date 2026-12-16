import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { readImageMetadata } from "@poe-code/image-ast/portable";

import { identifyDisplayMetadata } from "./identify-file.js";
import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

// Native-decodable libavif monochrome and YUV420 controls, plus a grayscale PNG.
// Large source: libvips eef6e64 test/test-suite/images/17000x17000.avif.
const fixtures = [
  ["monochrome.avif", "AVIF 16x16 8 sRGB TopLeft srgb  3.0"],
  ["monochrome-rgb.avif", "AVIF 16x16 8 sRGB TopLeft srgb  3.0"],
  ["monochrome-large.avif", "AVIF 17000x17000 8 sRGB TopLeft srgb  3.0"],
  ["monochrome.png", "PNG 16x16 8 Gray Undefined gray  2.0"]
] as const;

  for (const command of ["identify", "magick"] as const) {
    it(`reports loaded monochrome AVIF channels (${command}, sync)`, async () => {
      const files = new Map(fixtures.map(([name]) => [`/${name}`, readFileSync(new URL(`./fixtures/${name}`, import.meta.url))]));
      const originals = new Map([...files].map(([name, bytes]) => [name, Buffer.from(bytes)]));
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      for (const [name, bytes] of files) await writeFuseFile(filesystem, name, bytes);
      const args = [...(command === "magick" ? ["identify"] : []), "-ping", "-format",
        "%m %wx%h %z %[colorspace] %[orientation] %[channels]\\n", ...files.keys()];

      const result = (command === "magick" ? runMagickCliSync : runIdentifyCliSync)(args, files);
      expect(result).toEqual({ exitCode: 0, stdout: fixtures.map(([, expected]) => expected + "\n").join(""), stderr: "" });
      for (const [name, bytes] of files) {
        expect(bytes).toEqual(originals.get(name));
        expect(Buffer.from(await readFuseFile(filesystem, name))).toEqual(bytes);
      }
    });
  }

it("normalizes HEIF loaded channels without changing encoded metadata or alpha", () => {
  const metadata = readImageMetadata(readFileSync(new URL("./fixtures/monochrome-large.avif", import.meta.url)));
  expect(metadata).toMatchObject({ space: "b-w", channels: 1, properties: { "heic:cicp": "1/13/6/1" } });
  for (const format of ["avif", "heif", "heic"] as const) for (const hasAlpha of [false, true]) {
    expect(identifyDisplayMetadata({ ...metadata, format, hasAlpha })).toMatchObject({
      space: "srgb", channels: hasAlpha ? 4 : 3, hasAlpha, properties: metadata.properties
    });
  }
  expect(metadata).toMatchObject({ space: "b-w", channels: 1 });
});

  it(`reads monochrome AVIF pixels (sync)`, async () => {
    const bytes = readFileSync(new URL("./fixtures/monochrome.avif", import.meta.url));
    const previous = Uint8Array.of(42);
    const files = new Map<string, Uint8Array>([["/input.avif", bytes], ["/out.png", previous]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [name, value] of files) await writeFuseFile(filesystem, name, value);
    for (const args of [["identify", "-ping", "-format", "%[mean]", "/input.avif"], ["/input.avif", "/out.png"]]) {
      const result = runMagickCliSync(args, files);
      expect(result.exitCode).toBe(0);
      if (args[0] === "identify") expect(Number(result.stdout)).toBeGreaterThanOrEqual(0);
      else expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
      if (args[0] !== "identify") expect(readImageMetadata(files.get("/out.png")!).format).toBe("png");
      expect(await readFuseFile(filesystem, "/out.png")).toEqual(previous);
    }
  });
