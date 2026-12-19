import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runConvertCli, runConvertCliSync } from "./index.js";
import references from "./thumbnail-precision-fixtures.json" with { type: "json" };

// Exact raw-output SHA-256 recordings from ImageMagick 7.1.2-38 Q16-HDRI
// (@ai-ecoverse/wasm-imagemagick 7.1.2-38-1). No reference runtime runs in tests.
function miff(width: number, height: number, space: string, pixels: number[]): Uint8Array {
    return Buffer.concat([Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=${width} rows=${height} depth=8\ncolorspace=${space} compression=None\n\f\n:\x1a`), Buffer.from(pixels)]);
}

for (const [key, expected] of Object.entries(references.checker)) {
    const [w, h, pattern, filter, operation] = key.split("/");
    const width = Number(w), height = Number(h);
    const input = miff(width, height, "sRGB", Array.from({ length: width * height }, (_, i) =>
        pattern === "uniform" ? [127, 128, 129, 255] : (i % width + Math.floor(i / width)) % 2 ? [255, 0, 0, 255] : [0, 0, 255, 255]).flat());
    const sizes = operation === "thumbnail" ? width === 8 ? ["3x3!", "6x5!"] : [`${width * 3 / 8}x${height * 3 / 8}!`, `${width * 3 / 4}x${height * 3 / 4}!`]
        : [`${width * 2}x${height * 2}!`, `${width * 5 / 8}x${height * 5 / 8}!`, `${width}x${height}!`];
    const args = ["/in.miff", "-filter", filter!, ...sizes.flatMap(size => [`-${operation}`, size, "-depth", "8"]), "-write", "rgba:/out", "-format", "%w,%h", "info:"];
    it(`matches every Q16-HDRI byte for ${key}`, () => {
        const files = new Map([["/in.miff", input]]);
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toBe(sizes.at(-1)!.slice(0, -1).split("x").join(","));
        expect(createHash("sha256").update(files.get("/out")!).digest("hex")).toBe(expected);
    });
    if (key === "8/6/checker/Triangle/thumbnail") {
        it.each(["buffered", "stored"])(`%s: retains thumbnail precision across both passes`, async mode => {
            const files = new Map([["/in.miff", input]]), fs = createMemoryFuseFileSystem();
            try {
                await writeFuseFile(fs, "/in.miff", input);
                const result = await runConvertCli(args, mode === "stored" ? { filesystem: fs, cwd: "/" } : files);
                expect(result.exitCode, result.stderr).toBe(0);
                expect(result.stdout).toBe("6,5");
                const output = mode === "stored" ? await readFuseFile(fs, "/out") : files.get("/out")!;
                expect(createHash("sha256").update(output).digest("hex")).toBe(expected);
            } finally { await fs.destroy(); }
        });
    }
}

for (const [key, expected] of Object.entries(references.alpha)) {
    const [space, alpha, source, geometry, filter, depth] = key.split("/");
    const [width, height] = source!.split("x").map(Number) as [number, number];
    const channels = space === "CMYK" ? 4 : space === "Gray" ? 1 : 3;
    const input = miff(width, height, space!, Array.from({ length: width * height }, (_, i) => [
        ...Array.from({ length: channels }, (_, c) => (i * 37 + c * 61) % 256),
        alpha === "opaque" ? 255 : alpha === "binary" ? i % 2 * 255 : [0, 85, 170, 255][i % 4]!
    ]).flat());
    const format = space === "CMYK" ? "cmyka" : space === "Gray" ? "graya" : "rgba";
    const args = ["/in.miff", "-filter", filter!, "-resize", geometry!, "-depth", depth === "depth16" ? "16" : "8", "-write", `${format}:/out`, "-format", "%wx%h", "info:/meta"];
    it(`matches every Q16-HDRI byte for ${key}`, () => {
        const files = new Map([["/in.miff", input]]);
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(Buffer.from(files.get("/meta")!).toString()).toBe(geometry!.slice(0, -1));
        expect(createHash("sha256").update(files.get("/out")!).digest("hex")).toBe(expected);
    });
    if (key === "sRGB/binary/3x2/11x7!/Catrom") {
        it.each(["buffered", "stored"])(`%s: chooses the native pass order for alpha`, async mode => {
            const files = new Map([["/in.miff", input]]), fs = createMemoryFuseFileSystem();
            try {
                await writeFuseFile(fs, "/in.miff", input);
                const result = await runConvertCli(args, mode === "stored" ? { filesystem: fs, cwd: "/" } : files);
                expect(result.exitCode, result.stderr).toBe(0);
                const output = mode === "stored" ? await readFuseFile(fs, "/out") : files.get("/out")!;
                expect(createHash("sha256").update(output).digest("hex")).toBe(expected);
            } finally { await fs.destroy(); }
        });
    }
}
