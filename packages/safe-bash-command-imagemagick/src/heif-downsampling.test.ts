import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";

for (const kind of ["grid", "gradient"]) for (const retained of [false, true]) {
  it(`honors and clears AVIF downsampling on ${kind}, retained=${retained}`, async () => {
    // Inputs from the recorded ImageMagick 7.1.2-35 comparison.
    const input = Buffer.concat([
      Buffer.from("P7\nWIDTH 16\nHEIGHT 16\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"),
      Buffer.from(Array.from({ length: 256 }, (_, i) => {
        const x = i % 16, y = Math.floor(i / 16);
        return kind === "grid" ? (x + y) % 2 ? [0, 128, 255] : [255, 0, 0]
          : [x * 17, y * 17, (x * 39 + y * 53) % 256];
      }).flat())
    ]);
    const files = new Map([["/in.pam", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.pam", input);
    const args = ["/in.pam", "-quality", "75", "-define", "heic:chroma-downsampling=nearest-neighbor", "-write", "/nearest.avif",
      "-define", "heic:chroma-downsampling=average", "-write", "/average.avif", "+define", "heic:chroma-downsampling", "/default.avif"];
    const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const pixels = await Promise.all(["nearest", "average", "default"].map(async name => {
      const bytes = retained ? await readFuseFile(filesystem, `/${name}.avif`) : files.get(`/${name}.avif`)!;
      return decodeImage(bytes).data;
    }));
    expect(pixels[0]).not.toEqual(pixels[1]);
    expect(pixels[0]).toEqual(pixels[2]);
  });
}
