import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI promotes Gray even when the target matches no pixel.

    for (const fill of ["#cf4683", "#777777"]) {
        for (const space of ["Gray", "sRGB"]) {
            it.each(["metadata", "unchanged", "red-negate"])(`sync: missed ${fill} flood fill on ${space}, %s`, async output => {
                const files = new Map<string, Uint8Array>();

                const argv = ["xc:#34a05c", "-colorspace", space, "-fill", fill, "-floodfill", "+0+0", "black",
                    ...(output === "metadata" ? ["-format", "%[colorspace]:%[channels]", "info:out"]
                        : [...(output === "red-negate" ? ["-channel", "R", "-negate", "+channel"] : []), "-depth", "8", "rgba:out"])];

                const result = runMagickCliSync(argv, files);
                expect(result.exitCode).toBe(0);
                expect(result.stderr).toBe("");
                const bytes = files.get("out")!;
                const expected = output === "metadata" ? "sRGB:srgb  3.0"
                    : space === "Gray" ? output === "red-negate" ? "7b8484ff" : "848484ff"
                        : output === "red-negate" ? "cba05cff" : "34a05cff";
                expect(Buffer.from(bytes).toString(output === "metadata" ? "utf8" : "hex")).toBe(expected);
            });
        }
    }
