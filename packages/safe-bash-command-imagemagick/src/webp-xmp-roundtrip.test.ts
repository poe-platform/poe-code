import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage, readImageMetadata } from "@poe-code/image-ast/portable";

import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow 9990410f002fe8e8667511e53f7454d71cb8fbda, Tests/images/flower2.webp.
// SHA256: 94d4f2deeb5d8b04d4aaf1173a34647e6743ecc7076987f7eb98522522b78846.
const original = new Uint8Array(readFileSync(new URL("../../image-ast/src/fixtures/webp-xmp-flower.webp", import.meta.url)));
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

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  for (const [variant, input, expected] of [["original", original, xmp], ["edited", edited, edited.slice(xmpOffset + 8, xmpOffset + 8 + 3467)], ["removed", removed, undefined], ["png", png, xmp]] as const) {
    it(`preserves ${variant} XMP and explicit removal (${mode})`, async () => {
      const before = input.slice();
      const files = new Map([["/input", input]]), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input", input);
      const run = async (args: string[]) => {
        if (mode !== "command") return mode === "sync" ? runMagickCliSync(args, files)
          : runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        let stdout = "", stderr = "";
        const result = await createMagickCommand().execute({ command: "magick", cwd: "/", env: {}, fs:fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        return { ...result, stdout, stderr };
      };
      for (const ping of [[], ["-ping"]]) {
        const identified = await run(["identify", ...ping, "-format", "%[profiles]", "/input"]);
        expect(identified).toEqual({ exitCode: 0, stdout: expected ? "exif,icc,xmp" : "exif,icc", stderr: "" });
      }
      for (const [extension, options] of [["webp", []], ["webp", ["-define", "webp:lossless=true"]], ["png", []], ["jpg", []], ["webp", ["-strip", "-define", "webp:lossless=true"]], ["webp", ["+profile", "xmp", "-define", "webp:lossless=true"]]] as const) {
        const path = `/output.${extension}`;
        expect(await run(["/input", ...options, path])).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const output = mode === "retained" || mode === "command" ? await readFuseFile(fs, path) : files.get(path)!;
        if (mode !== "sync" && extension === "webp") {
          const reference = new Map([["/input", input]]);
          expect(runMagickCliSync(["/input", ...options, path], reference)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
          expect(Buffer.from(output).equals(reference.get(path)!)).toBe(true);
        }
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
}
