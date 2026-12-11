import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n3 2\n255\n"), Buffer.from("ff000000ff000000ffffee00991177245384", "hex")]);

// ImageMagick 7.1.2-35 Q16-HDRI: dimensions and first pixel distinguish 0/90/180 degrees.

    it.each([
        ["%[fx:n*90]", "3x2,srgb(36,83,132);3x2,srgb(36,83,132);"],
        ["%[fx:t*90]", "3x2,srgb(255,0,0);2x3,srgb(255,238,0);"],
        ["180", "3x2,srgb(36,83,132);3x2,srgb(36,83,132);"],
    ])(`uses the current image list for rotation %s (sync)`, async (angle, expected) => {
        const files = new Map<string, Uint8Array>([["im.ppm", input]]);

        const args = ["im.ppm", "im.ppm", "-rotate", angle, "-format", "%wx%h,%[pixel:p{0,0}];", "info:out"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = files.get("out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
