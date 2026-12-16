import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { runMagickCli, runMagickCliSync } from "./index.js";

const input = readFileSync(new URL("./fixtures/image-ast/avif/alpha-profile.avif", import.meta.url));
const reference = decodeImage(readFileSync(new URL("./fixtures/image-ast/avif/alpha-profile.png", import.meta.url)));
for (const mode of ["sync", "async", "retained"] as const) {
  it(`crops and rotates AVIF with native-reference alpha and ICC (${mode})`, async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.avif", input);
    const files = new Map<string, Uint8Array>([["/in.avif", input]]);
    const args = ["/in.avif", "-crop", "40x28+5+7", "+repage", "-rotate", "90", "/out.png"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : mode === "async" ? await runMagickCli(args, files)
      : await runMagickCli(args, { filesystem, cwd: "/" });
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const image = decodeImage(mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!);
    expect(image).toMatchObject({ format: "png", width: 28, height: 40, hasAlpha: true });
    expect([...image.icc!]).toEqual([...reference.icc!]);
    for (let y = 0; y < 40; y++) for (let x = 0; x < 28; x++) for (let c = 0; c < 4; c++) {
      const source = ((7 + 27 - x) * 64 + 5 + y) * 4 + c;
      expect(Math.abs(image.data[(y * 28 + x) * 4 + c]! - reference.data[source]!)).toBeLessThanOrEqual(c === 3 ? 0 : 1);
    }
  });
}
