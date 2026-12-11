import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n8 4\n255\n"), Buffer.from(Array.from({ length: 96 }, (_, i) => (13 * i + 9) % 256))]);
const palette = Buffer.concat([Buffer.from("P6\n4 1\n255\n"), Buffer.from("000000ff000000ff00ffffff", "hex")]);

// Native ImageMagick Q16-HDRI: remapping keeps CMYK active and selects four colors.

    for (const [dither, hash] of [
        [["+dither"], "28dd10cdfcfc3824a9a1b743c1a61d28cef3064ea02b02b06d474e9f087dc7f6"],
        [["-dither", "FloydSteinberg"], "800ce60216824d1e7a423d4cfc3012f5a90d35b5fd8576fc9b25ba3350d68e8e"],
        [["-dither", "Riemersma"], "94eed5e34439bd688958ca6d50bdb55324e9f730cf4170b8cd5547404b32c48d"]
    ] as const) for (const srgb of [false, true]) {
        it.each(["raw", "count"])(`sync: remapped CMYK %s (${dither.join(" ")}, sRGB=${srgb})`, async output => {
            const files = new Map<string, Uint8Array>([["in.ppm", input], ["pal.ppm", palette]]);

            const argv = ["in.ppm", "-colorspace", "CMYK", ...dither, "-remap", "pal.ppm",
                ...(srgb ? ["-colorspace", "sRGB"] : []),
                ...(output === "raw" ? ["-depth", "8", "rgba:/out"] : ["-format", "%[colorspace]|%k", "info:/out"])];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const bytes = files.get("/out")!;
            if (output === "count") expect(Buffer.from(bytes).toString()).toBe(`${srgb ? "sRGB" : "CMYK"}|4`);
            else {
                expect(bytes.length).toBe(128);
                expect(Buffer.from(bytes.subarray(0, 4)).toString("hex")).toBe("000000ff");
                expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
            }
        });
    }

// ImageMagick 7.1.2-35 Q16-HDRI clears black ink when the palette is CMYK too.

    for (const [palette, original, remapped, rgb] of [
        ["#be429a", "00a63041ff", "00a63000ff", "ff59cfff"],
        ["#ff0099", "00ff6600ff", "00ff6600ff", "ff0099ff"]
    ] as const) {
        it.each(["none", "FloydSteinberg", "Riemersma"])(`sync: remaps CMYK palette ${palette} with %s dithering`, async dither => {
            const files = new Map<string, Uint8Array>();

            const argv = ["(", `xc:${palette}`, "-colorspace", "CMYK", "-write", "mpr:p",
                "-depth", "8", "-write", "cmyka:/palette", "+delete", ")",
                "xc:#34a05c", "-colorspace", "CMYK", "-depth", "8", "-write", "cmyka:/source",
                ...(dither === "none" ? ["+dither"] : ["-dither", dither]), "-remap", "mpr:p",
                "-format", "%[colorspace]", "-write", "info:/space", "-write", "cmyka:/inks",
                "-colorspace", "sRGB", "rgba:/out"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            for (const [path, expected] of [["/palette", original], ["/source", "ac006c5fff"], ["/space", "CMYK"], ["/inks", remapped], ["/out", rgb]] as const) {
                const bytes = files.get(path)!;
                expect(Buffer.from(bytes).toString(path === "/space" ? "utf8" : "hex"), path).toBe(expected);
            }
        });
    }
