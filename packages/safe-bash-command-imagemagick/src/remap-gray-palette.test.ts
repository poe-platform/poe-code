import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: assign using the original palette,
// then replace its two Gray entries with black and white.

    it.each([
        [["#555555"], "Gray", "black white", "555555ff555555ff"],
        [["#555555", "#999999"], "Gray", "black white", "000000ffffffffff"],
        [["#555555", "#777777", "#999999"], "Gray", "black white", "555555ff999999ff"],
        [["#555555", "#555555"], "Gray", "black white", "555555ff555555ff"],
        [["#999999", "#555555"], "Gray", "black white", "000000ffffffffff"],
        [["#555555", "#999999"], "sRGB", "black white", "555555ff999999ff"],
        [["#222222", "#444444"], "Gray", "#222222 #444444 #666666 #888888 #bbbbbb", "000000ffffffffffffffffffffffffffffffffff"],
        [["#555555", "#999999"], "Gray", "#222222 #444444 #666666 #888888 #bbbbbb", "000000ff000000ff000000ffffffffffffffffff"],
    ] as const)(`sync: remaps %j in %s from %s`, async (palette, space, source, expected) => {
        for (const dither of [["+dither"], ["-dither", "FloydSteinberg"], ["-dither", "Riemersma"]]) {

            const files = new Map<string, Uint8Array>();
            const argv = ["(", ...palette.map(color => `xc:${color}`), "+append", "-colorspace", space,
                "-write", "mpr:p", "+delete", ")", ...source.split(" ").map(color => `xc:${color}`), "+append", ...dither,
                "-remap", "mpr:p", "-colorspace", "sRGB", "-depth", "8", "rgba:out.raw"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode, String(result.stderr)).toBe(0);
            const output = files.get("out.raw")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        }
    });
