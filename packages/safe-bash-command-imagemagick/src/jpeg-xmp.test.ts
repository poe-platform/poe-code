import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage, readImageMetadata } from "@poe-code/image-ast/portable";

import { runMagickCli, runMagickCliSync } from "./index.js";

const jpeg = new Uint8Array(readFileSync(new URL("../../image-ast/src/fixtures/jpeg-xmp-cmyk.jpg", import.meta.url)));
const xmp = jpeg.slice(12556, 18674);
const image = { ...decodeImage(jpeg), xmp };
const png = encodeImage(image, { format: "png" }).data;
const { xmp: ignoredXmp, ...rgb } = decodeImage(png);
const progressive = encodeImage(rgb, { format: "jpeg", jpegProgressive: true }).data;
// Insert the source APP1 independently of the JPEG writer under test.
const progressiveInput = new Uint8Array(Buffer.concat([progressive.subarray(0, 2), jpeg.subarray(12523, 18674), progressive.subarray(2)]));

for (const mode of ["sync", "buffered", "retained"] as const) {
  for (const [inputName, input, extension] of [["JPEG", jpeg, "png"], ["PNG", png, "jpg"], ["progressive JPEG", progressiveInput, "png"], ["JPEG rewrite", progressiveInput, "jpg"]] as const) {
    it(`preserves real XMP and EXIF in ${inputName} conversion (${mode})`, async () => {
      const files = new Map<string, Uint8Array>([["/input", input]]), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input", input);
      const run = (args: string[]) => mode === "sync" ? runMagickCliSync(args, files)
        : runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
      for (const ping of [[], ["-ping"]]) {
        const identified = await run(["identify", ...ping, "-format", "%[profiles]", "/input"]);
        expect(identified.exitCode, identified.stderr).toBe(0);
        expect(identified.stdout).toContain("xmp");
        expect(identified.stdout).toContain("exif");
      }
      for (const options of [[], ["-strip"], ["+profile", "xmp"], ["+profile", "*"], ["+profile", "exif"]]) {
        const outputPath = `/output.${extension}`;
        expect(await run(["/input", "-colorspace", "sRGB", ...options, outputPath]))
          .toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = mode === "retained" ? await readFuseFile(fs, outputPath) : files.get(outputPath)!;
        const metadata = readImageMetadata(output);
        expect(metadata.xmp).toEqual(options.length === 0 || options[1] === "exif" ? xmp : undefined);
        if (options.length === 0 || options[1] === "xmp") expect(metadata.exif).toBeDefined();
        else expect(metadata.exif).toBeUndefined();
        expect(metadata).toMatchObject({ width: 100, height: 100 });
      }
    });
  }
}
