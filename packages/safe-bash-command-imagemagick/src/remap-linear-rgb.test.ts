import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const space of ["RGB", "sRGB"]) {
        for (const convertBack of [false, true]) {
            it(`sync: remaps ${space} to sRGB${convertBack ? " with subsequent conversion" : ""}`, async () => {
                const prefix = ["in.ppm", "-colorspace", space, "+dither", "-remap", "pal.ppm", ...(convertBack ? ["-colorspace", "sRGB"] : [])];
                for (const info of [false, true]) {
                    const files = new Map([
                        ["in.ppm", Buffer.concat([Buffer.from("P6\n8 4\n255\n"), Buffer.from(Array.from({ length: 96 }, (_, i) => (13 * i + 9) % 256))])],
                        ["pal.ppm", Buffer.concat([Buffer.from("P6\n4 1\n255\n"), Buffer.from("000000ff000000ff00ffffff", "hex")])]
                    ]);

                    const argv = [...prefix, ...(info ? ["-format", "%[colorspace]|%k", "info:"] : ["-depth", "8", "rgba:out.raw"])];
                    const result = runConvertCliSync(argv, files);
                    expect(result.exitCode).toBe(0);
                    if (info) expect(result.stdout.trim()).toBe("sRGB|4");
                    else {
                        const output = files.get("out.raw")!;
                        expect(output.length).toBe(128);
                        // Native ImageMagick 7.1.2-35 Q16-HDRI reference.
                        expect(createHash("sha256").update(output).digest("hex")).toBe("28dd10cdfcfc3824a9a1b743c1a61d28cef3064ea02b02b06d474e9f087dc7f6");
                    }
                }
            });
        }
    }
