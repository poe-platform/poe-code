import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";
import cases from "./png-declared-gamma.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI RGBA pixels and working gamma.
for (const retained of [false, true]) {
  it.each(cases)(`preserves declared PNG gamma for $name, retained=${retained}`, async ({ input, gamma, depth, pixels, metadata }) => {
    const bytes = Buffer.from(input, "hex");
    const files = new Map<string, Uint8Array>([["/in.png", bytes]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", bytes);
    const args = ["/in.png", "-gamma", gamma, "-depth", String(depth), "-endian", "MSB", "-define", "png:color-type=6",
      "-write", "/out.png", "-write", "RGBA:/out.raw", "-format", "%[colorspace]|%[gamma]|%w,%h;", "info:/out.meta"];
    const result = retained
      ? await runMagickCli(args, { filesystem: fs, cwd: "/" })
      : await runConvertCli(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = retained ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
    const raw = retained ? await readFuseFile(fs, "/out.raw") : files.get("/out.raw")!;
    const info = retained ? await readFuseFile(fs, "/out.meta") : files.get("/out.meta")!;
    expect.soft(new TextDecoder().decode(info)).toBe(metadata);
    expect.soft(Buffer.from(raw).toString("hex")).toBe(pixels);
    const decoded = decodeImage(output);
    const expected = Buffer.from(pixels, "hex");
    expect.soft(Array.from(depth === 16 ? decoded.data16! : decoded.data)).toEqual(
      depth === 16 ? Array.from({ length: expected.length / 2 }, (_, i) => expected.readUInt16BE(i * 2)) : Array.from(expected)
    );
    expect.soft(decoded.gamma).toBe(Math.round(Number(metadata.split("|")[1]) * 100000) / 100000);
  });
}
