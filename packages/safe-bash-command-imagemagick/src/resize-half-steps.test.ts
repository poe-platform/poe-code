import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync } from "./index.js";
import fixtures from "./resize-half-steps-fixtures.json" with { type: "json" };

function inputImage(width: number, height: number, color?: number[]) {
    const pixels = Buffer.from(Array.from({ length: width * height }, (_, i) => color ??
        ((i % width + Math.floor(i / width)) % 2 ? [255, 0, 0, 255] : [0, 0, 255, 255])).flat());
    return Buffer.concat([Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colorspace=sRGB matte=True\ncolumns=${width} rows=${height} depth=8\n\f\n:\x1a`), pixels]);
}

// Complete RGBA SHA-256 references from @ai-ecoverse/wasm-imagemagick 7.1.2-38-1 (Q16-HDRI).
it.each(fixtures)("preserves checkerboard half steps: $width x $height $filter $sequence", async ({ width, height, filter, operations, hash }) => {
    const files = new Map<string, Uint8Array>([["/in.miff", inputImage(width, height)]]);
    const result = await runConvertCli(["/in.miff", "-filter", filter, ...operations, "-depth", "8", "-write", "rgba:/out", "-format", "%w,%h", "info:"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: `${width * 5 / 8},${height * 5 / 8}` });
    expect(createHash("sha256").update(files.get("/out")!).digest("hex")).toBe(hash);
});

it.each(["Hermite", "Gaussian"])("preserves adjacent uniform colors with %s", async filter => {
    const color = [127, 128, 129, 255];
    const files = new Map<string, Uint8Array>([["/in.miff", inputImage(32, 24, color)]]);
    const result = await runConvertCli(["/in.miff", "-filter", filter, "-resize", "20x15!", "-depth", "8", "rgba:/out"], files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(files.get("/out")).toEqual(Uint8Array.from(Array.from({ length: 20 * 15 }, () => color).flat()));
});

it.each(["sync", "retained"])("preserves half steps through the %s API", async mode => {
    const { width, height, filter, operations, hash } = fixtures[0]!;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const input = inputImage(width, height), files = new Map([["/in.miff", input]]);
    const args = ["/in.miff", "-filter", filter, ...operations, "-depth", "8", "rgba:/out"];
    await writeFuseFile(fs, "/in.miff", input);
    const result = mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = mode === "sync" ? files.get("/out")! : await readFuseFile(fs, "/out");
    expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
});
