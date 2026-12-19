import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runMagickCli, runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: complete RGBA16 MSB output, including opaque alpha.
for (const api of ["sync", "map", "retained"] as const)
it.each([
    ["HitAndMiss", "background", "969696969696ffff000000000000ffff"],
    ["Thinning", "background", "323232323232ffff323232323232ffff"],
    ["Thicken", "background", "ffffffffffffffff323232323232ffff"],
    ["HitAndMiss", "edge", "000000000000ffff000000000000ffff"],
    ["Thinning", "edge", "c8c8c8c8c8c8ffff323232323232ffff"],
    ["Thicken", "edge", "c8c8c8c8c8c8ffff323232323232ffff"],
])(`matches %s with %s virtual pixels (${api})`, async (method, virtualPixel, expected) => {
    const input = Buffer.concat([
        Buffer.from("P7\nWIDTH 2\nHEIGHT 1\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
        Buffer.from([200, 200, 200, 255, 50, 50, 50, 255]),
    ]);
    const args = ["/in.pam", "-channel", "RGB", "-background", "black", "-virtual-pixel", virtualPixel,
        "-morphology", method, "3x1:0,1,0", "-depth", "16", "-endian", "MSB", "rgba:/out.raw"];
    const files = new Map([["/in.pam", input]]);
    if (api === "retained") {
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.pam", input);
        expect(await runMagickCli(args, { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(await readFuseFile(filesystem, "/out.raw")).toString("hex")).toBe(expected);
    } else {
        expect(api === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, files)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(Buffer.from(files.get("/out.raw")!).toString("hex")).toBe(expected);
    }
});

for (const method of ["HitAndMiss", "Thinning", "Thicken"])
it.each(["background", "edge"])(`matches an independent cross-neighborhood model for ${method} (%s)`, virtualPixel => {
    const width = 3, height = 2;
    const pixels = [200, 120, 240, 180, 50, 70, 30, 20, 180, 190, 150, 200,
        60, 20, 80, 40, 220, 230, 200, 160, 10, 40, 90, 255];
    const background = [125, 150, 175, 255];
    const input = Buffer.concat([
        Buffer.from(`P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`),
        Buffer.from(pixels),
    ]);
    const expected = Buffer.alloc(pixels.length * 2);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 4; c++) {
        const index = (y * width + x) * 4 + c, source = pixels[index]!;
        const neighbors = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].map(([nx, ny]) => {
            if (virtualPixel === "background" && (nx! < 0 || nx! >= width || ny! < 0 || ny! >= height)) return background[c]!;
            const sx = Math.max(0, Math.min(width - 1, nx!)), sy = Math.max(0, Math.min(height - 1, ny!));
            return pixels[(sy * width + sx) * 4 + c]!;
        });
        const match = Math.max(0, source - Math.max(...neighbors));
        const result = c === 3 ? source : method === "HitAndMiss" ? match
            : method === "Thinning" ? source - match : Math.min(255, source + match);
        expected.writeUInt16BE(result * 257, index * 2);
    }
    const files = new Map([["/in.pam", input]]);
    expect(runMagickCliSync(["/in.pam", "-channel", "RGB", "-background", "#7d96af", "-virtual-pixel", virtualPixel,
        "-morphology", method, "3x3:nan,0,nan,0,1,0,nan,0,nan",
        // Later settings must not replace the morphology operation's background.
        "-background", "white", "-virtual-pixel", "edge", "-depth", "16", "-endian", "MSB", "rgba:/out.raw"], files))
        .toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(files.get("/out.raw")!)).toEqual(expected);
});
