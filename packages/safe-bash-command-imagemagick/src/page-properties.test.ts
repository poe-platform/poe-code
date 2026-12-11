import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI results for the six-color 3x2 input.
const pixels = Buffer.from("ff000000ff000000ffffff0000ffffff00ff", "hex");
const expression = "%[fx:w+2]x%[fx:h+1]+1+1";
const cases = [
    { args: ["/in.png", "-set", "option:mycanvas", "6x5+1+1", "-repage", "%[mycanvas]"], width: 6, height: 5 },
    { args: ["-set", "option:mycanvas", "6x5+1+1", "-page", "%[mycanvas]", "/in.png"], width: 6, height: 5 },
    { args: ["-set", "option:mycanvas", "6x5+1+1", "-page", "%[option:mycanvas]", "/in.png"], width: 6, height: 5 },
    { args: ["/in.png", "-set", "mycanvas", "6x5+1+1", "-repage", "%[mycanvas]"], width: 6, height: 5 },
    { args: ["/in.png", "-set", "option:mycanvas", "6x5+1+1", "-repage", "%[mycanvas]", "-set", "option:mycanvas", "9x8+2+2"], width: 6, height: 5 },
    { args: ["-set", "option:mycanvas", "6x5+1+1", "-page", "%[mycanvas]", "-set", "option:mycanvas", "9x8+2+2", "/in.png"], width: 6, height: 5 },
    { args: ["/in.png", "-page", expression], width: 5, height: 3 },
    { args: ["/in.png", "-repage", expression], width: 5, height: 3 },
    { args: ["/in.png", "-repage", "7x4+2+1", "-repage", expression], width: 5, height: 3 },
    { args: ["/in.png", "-repage", "7x4+2+1", "-set", "page", expression], width: 5, height: 3 },
    { args: ["/in.png", "-repage", "6x5+1+1"], width: 6, height: 5 },
    { args: ["-page", "6x5+1+1", "/in.png"], width: 6, height: 5 },
];

    for (const flatten of [false, true]) {
        for (const output of ["info", "png"] as const) {
            it.each(cases)(`sync ${output}, flatten=${flatten}: $args`, async ({ args, width, height }) => {
                const x = 1, y = 1;
                const input = await sharp(pixels, { raw: { width: 3, height: 2, channels: 3 } }).png().toBuffer();
                const files = new Map<string, Uint8Array>([["/in.png", input], ["/out.png", Buffer.from("KEEP")]]);

                const argv = [...args, "-background", "black", ...(flatten ? ["-flatten"] : []),
                    ...(output === "info" ? ["-format", "%wx%h|%g", "info:"] : ["PNG32:/out.png"])];
                const stderr = "";

                const result = runConvertCliSync(argv, files);
                expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
                if (output === "info") {
                    const offset = flatten ? "+0+0" : `${x >= 0 ? "+" : ""}${x}+${y}`;
                    expect(result.stdout).toBe(`${flatten ? `${width}x${height}` : "3x2"}|${width}x${height}${offset}`);
                    return;
                }
                const decoded = decodeImage(files.get("/out.png")!);
                expect([decoded.width, decoded.height]).toEqual(flatten ? [width, height] : [3, 2]);
                expect(decoded.virtualCanvas ?? { width: decoded.width, height: decoded.height, x: 0, y: 0 }).toEqual({ width, height, x: flatten ? 0 : x, y: flatten ? 0 : y });
                const original = decodeImage(input).data;
                if (!flatten) {
                    expect(decoded.data).toEqual(original);
                    return;
                }
                const expected = new Uint8Array(width * height * 4);
                for (let i = 3; i < expected.length; i += 4) expected[i] = 255;
                for (let row = 0; row < 2; row++) {
                    for (let column = 0; column < 3; column++) {
                        const dx = column + x, dy = row + y;
                        if (dx < 0 || dx >= width || dy < 0 || dy >= height) continue;
                        const source = (row * 3 + column) * 4;
                        expected.set(original.subarray(source, source + 4), (dy * width + dx) * 4);
                    }
                }
                expect(decoded.data).toEqual(expected);
            });
        }
    }
