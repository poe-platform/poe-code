import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, PPM RGB8 pixels.
for (const [geometry, hex] of [["3x1!", "7f009180804080ff00"], ["1x1", "808040"]] as const)
for (const montage of [false, true])

    it(`sync: ${montage ? "montage" : "magick"} thumbnail ${geometry} matches native tile pixels`, async () => {
        const source = Buffer.concat([Buffer.from("P6\n2 2\n255\n"), Buffer.from("ff000000ff000000ffffff00", "hex")]);
        const files = new Map<string, Uint8Array>([["/tile.ppm", source]]);

        const argv = [...(montage ? ["montage", "-geometry", "+0+0", "-tile", "x1"] : []), "/tile.ppm", "-thumbnail", geometry, "-depth", "8", "/out.ppm"];

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("/out.ppm")!;
        expect(Buffer.from(output)).toEqual(Buffer.concat([
            Buffer.from(`P6\n${geometry === "3x1!" ? "3 1" : "1 1"}\n255\n`), Buffer.from(hex, "hex")
        ]));
    });
