import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage, encodeImage, readImageMetadata } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

// Pillow 9990410f002fe8e8667511e53f7454d71cb8fbda, Tests/images/flower2.webp.
// SHA256: 94d4f2deeb5d8b04d4aaf1173a34647e6743ecc7076987f7eb98522522b78846.
const original = new Uint8Array(readFileSync(new URL("./fixtures/image-ast/webp-xmp-flower.webp", import.meta.url)));
const xmpOffset = 18076;
const xmp = original.slice(xmpOffset + 8, xmpOffset + 8 + 3467);
const edited = original.slice();
const date = new TextEncoder().encode("2013-07-04T17:23:10-03:00");
const dateOffset = Buffer.from(edited).indexOf(date, xmpOffset);
expect(dateOffset).toBeGreaterThan(xmpOffset);
edited[dateOffset + 2] = 50;
const removed = original.slice(0, xmpOffset);
removed[20]! &= ~4;
new DataView(removed.buffer).setUint32(4, removed.length - 8, true);
const pixels = decodeImage(original);
const exif = readImageMetadata(encodeImage(pixels, { format: "webp", lossless: true }).data).exif;
// Independently exercise WebP export with a PNG whose reader already preserves XMP.
const png = encodeImage({ ...pixels, xmp }, { format: "png" }).data;
// PNG stores density per meter; exporting it updates the EXIF resolution tags.
const pngExif = readImageMetadata(encodeImage(decodeImage(png), { format: "webp", lossless: true }).data).exif;

  for (const [variant, input, expected] of [["original", original, xmp], ["edited", edited, edited.slice(xmpOffset + 8, xmpOffset + 8 + 3467)], ["removed", removed, undefined], ["png", png, xmp]] as const) {
    it(`preserves ${variant} XMP and explicit removal (sync)`, () => {
      const before = input.slice();
      const files = new Map([["/input", input]]);

      for (const ping of variant === "original" ? [[], ["-ping"]] : [[]]) {
        const identified = runMagickCliSync(["identify", ...ping, "-format", "%[profiles]", "/input"], files);
        expect(identified).toEqual({ exitCode: 0, stdout: expected ? "exif,icc,xmp" : "exif,icc", stderr: "" });
      }
      for (const [extension, options] of variant === "original" ? [["webp", []], ["webp", ["-define", "webp:lossless=true"]], ["png", []], ["jpg", []], ["webp", ["-strip", "-define", "webp:lossless=true"]], ["webp", ["+profile", "xmp", "-define", "webp:lossless=true"]]] as const : [["webp", ["-define", "webp:lossless=true"]]] as const) {
        const path = `/output.${extension}`;
        expect(runMagickCliSync(["/input", ...options, path], files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get(path)!;

        const metadata = readImageMetadata(output);
        expect(metadata.xmp).toEqual(options[0] === "-strip" || options[0] === "+profile" ? undefined : expected);
        expect(metadata.icc).toEqual(options[0] === "-strip" ? undefined : pixels.icc);
        expect(metadata.exif).toEqual(options[0] === "-strip" ? undefined : variant === "png" ? pngExif : exif);
        expect(metadata).toMatchObject({ width: 300, height: 225 });
        if (extension === "png" || options.some(option => option === "webp:lossless=true")) expect(Buffer.from(decodeImage(output).data).equals(pixels.data)).toBe(true);
      }
      expect(Buffer.from(input).equals(before)).toBe(true);
    });
  }
