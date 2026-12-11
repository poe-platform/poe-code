import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCli, runConvertCliSync } from "./index.js";

// magick -size 1x1 xc:<color> -posterize <levels> -depth 8 rgba:-
for (const retained of [false, true]) {
    it.each([
        [4, "#ff000080", [255, 0, 0, 170]],
        [4, "#80402080", [85, 0, 0, 170]],
        [4, "#80402040", [0, 0, 0, 85]],
        [4, "#80402000", [0, 0, 0, 0]],
        [4, "#aaccffee", [170, 170, 255, 255]],
        [4, "#804020ff", [170, 85, 0, 255]],
        [2, "#80402080", [0, 0, 0, 255]],
        [3, "#80402080", [128, 0, 0, 128]],
        [8, "#80402080", [146, 36, 0, 146]],
        [16, "#80402080", [136, 68, 17, 136]],
        [17, "#80402080", [128, 64, 32, 128]]
    ] as const)(`posterizes with %i levels, %s like ImageMagick, retained=${retained}`, async (levels, color, expected) => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map<string, Uint8Array>();
        const filesystem = new Proxy(fs, { get(target, key) {
            if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file conversion forbidden"); };
            const value = Reflect.get(target, key, target);
            return typeof value === "function" ? value.bind(target) : value;
        } });
        const result = await runConvertCli(["-size", "1x1", `xc:${color}`, "-posterize", String(levels), "out.png"], retained ? { filesystem, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        expect([...decodeImage(retained ? await readFuseFile(fs, "/out.png") : files.get("out.png")!).data]).toEqual(expected);
    });
}

// Opaque gray PNG expectations verified with native ImageMagick 7.1.2.

    it.each([
        [4, 1, [], [85, 85, 85, 170]],
        [1, 4, [], [85, 85, 85, 170]],
        [4, 4, [], [85, 85, 170, 170, 170, 85, 85, 170, 170, 170, 170, 170, 170, 85, 170, 170]],
        [5, 3, [], [85, 170, 170, 170, 170, 85, 85, 170, 85, 85, 170, 170, 170, 170, 170]],
        [4, 1, ["+dither"], [85, 85, 85, 85]],
        [4, 1, ["-dither", "None"], [85, 85, 85, 85]],
        [4, 1, ["+dither", "-dither", "Riemersma"], [85, 85, 85, 170]],
    ] as const)(`sync: posterize dithering %ix%i %j`, async (width, height, options, expected) => {
        const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : 127);
        const input = await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
        const files = new Map([["in.png", input]]);

        const args = ["in.png", ...options, "-posterize", "4", "out.png"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("out.png")!);
        expect([...output.data]).toEqual(expected.flatMap(value => [value, value, value, 255]));
    });

// Native ImageMagick RGBA hashes cover storage boundaries and clipped Hilbert quadrants.
it.each([
    [1031, 5, "0e9f3735b1e4a3595be95b02561886fb6c69dc98ecf0a4e0523b2de9c384de4d"],
    [1, 4097, "109c0f8680a7d66a53efd9931dfa2bccbd8b1d690910dd89e78111d125a14198"],
] as const)("retains native posterize dithering across %ix%i", async (width, height, expected) => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const result = await runConvertCli(["-size", `${width}x${height}`, "xc:#7f7f7f", "-posterize", "4", "out.png"], { filesystem:filesystem, cwd: "/" });
    expect(result.exitCode).toBe(0);
    const output = decodeImage(await readFuseFile(filesystem, "/out.png"));
    expect(createHash("sha256").update(output.data).digest("hex")).toBe(expected);
});

// Native ImageMagick PNG24 fixture; expectations decoded independently as RGBA8.

    it.each([
        ["R", [], [0, 0, 0, 255, 255, 0, 0, 255, 128, 0, 0, 255]],
        ["R", ["+dither"], [0, 96, 160, 255, 255, 64, 16, 255, 128, 112, 176, 255]],
        ["G", [], [0, 128, 0, 255, 0, 128, 0, 255, 0, 128, 0, 255]],
        ["G", ["+dither"], [32, 128, 160, 255, 192, 128, 16, 255, 80, 128, 176, 255]],
        ["B", [], [0, 0, 128, 255, 0, 0, 0, 255, 0, 0, 128, 255]],
        ["B", ["+dither"], [32, 96, 128, 255, 192, 64, 0, 255, 80, 112, 128, 255]],
        ["RG", [], [0, 128, 0, 255, 255, 128, 0, 255, 128, 128, 0, 255]],
        ["RG", ["+dither"], [0, 128, 160, 255, 255, 128, 16, 255, 128, 128, 176, 255]],
        ["RGB", [], [0, 128, 128, 255, 255, 128, 0, 255, 128, 128, 128, 255]],
        ["RGB", ["+dither"], [0, 128, 128, 255, 255, 128, 0, 255, 128, 128, 128, 255]],
        ["A", [], [0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]],
        ["A", ["+dither"], [32, 96, 160, 255, 192, 64, 16, 255, 80, 112, 176, 255]],
    ] as const)(`sync: posterize channel %s %j`, async (channel, options, expected) => {
        const input = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAIAAACUgoPjAAAAEklEQVQI12NQSFhwwEEgoGADABEKA6ELQwJoAAAAAElFTkSuQmCC", "base64"));
        const files = new Map([["in.png", input]]);

        const args = ["in.png", "-channel", channel, ...options, "-posterize", "3", "+channel", "out.png"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("out.png")!);
        expect([...output.data]).toEqual(expected);
    });

    it.each([
        ["2", [0, 0, 255, 255]],
        ["2.9", [0, 0, 255, 255]],
        ["3", [0, 128, 255, 255]],
    ] as const)(`sync: truncates posterize level count %s`, async (levels, expected) => {
        const input = await sharp(Uint8Array.from([25, 100, 220]), {
            raw: { width: 1, height: 1, channels: 3 }
        }).png().toBuffer();
        const files = new Map([["in.png", input]]);

        const args = ["in.png", "+dither", "-posterize", levels, "out.png"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("out.png")!);
        expect([...output.data]).toEqual(expected);
    });

    it.each(["bogus", "4junk", "", "NaN", "Infinity", "4"])(
        `sync: validates posterize levels %j before replacing output`, async (levels) => {
            const input = await sharp(Uint8Array.from([25, 100, 220]), {
                raw: { width: 1, height: 1, channels: 3 }
            }).png().toBuffer();
            const original = await sharp(Uint8Array.from([255, 0, 0]), {
                raw: { width: 1, height: 1, channels: 3 }
            }).png().toBuffer();
            const files = new Map([["in.png", input], ["out.png", original]]);

            const args = ["in.png", "+dither", "-posterize", levels, "out.png"];

            const result = runConvertCliSync(args, files);
            const output = files.get("out.png")!;
            if (levels === "4") {
                expect(result.exitCode).toBe(0);
                expect([...decodeImage(output).data]).toEqual([0, 85, 255, 255]);
            } else {
                expect(result.exitCode).toBe(1);
                expect(result.stderr).toContain("-posterize");
                expect(output).toEqual(original);
            }
        }
    );
