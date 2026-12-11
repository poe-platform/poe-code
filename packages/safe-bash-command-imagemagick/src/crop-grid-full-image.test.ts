import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const pixels = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];
// Native ImageMagick stops subdivision once a tile covers the entire raster.

    it.each([
        ["+append", ["-gravity", "East"], "2x1-1+0@", "4x1:+0,+0;", [0, 1, 2, 3]],
        ["+append", ["-gravity", "East"], "2x1@", "3x1:+0,+0;3x1:+1,+0;", [0, 1, 2, 1, 2, 3]],
        ["+append", [], "2x1-1+0@", "1x1:+1,+0;1x1:+3,+0;", [1, 3]],
        ["-append", ["-gravity", "South"], "1x2+0-1@", "1x4:+0,+0;", [0, 1, 2, 3]],
    ] as const)(`stops full-image grid crops and preserves partial tiles (sync): %s %j %s`, async (append, gravity, geometry, metadata, indices) => {
        for (const output of ["info", "rgb"] as const) {
            const args = ["xc:red", "xc:lime", "xc:blue", "xc:white", append, "+repage", ...gravity,
                "-crop", geometry, ...(output === "info" ? ["-format", "%wx%h:%X,%Y;", "info:"] : ["-depth", "8", "rgb:/out.rgb"])];

            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            if (output === "info") expect(result.stdout).toBe(metadata);
            else expect(files.get("/out.rgb"))
                .toEqual(Uint8Array.from(indices.flatMap(index => pixels[index]!)));
        }
    });
