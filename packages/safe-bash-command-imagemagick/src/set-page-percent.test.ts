import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick treats page percentages as literal dimensions.

    for (const flatten of [false, true]) {
        it.each([
            ["25%", 25],
            ["25x25", 25],
            ["25", 3],
        ] as const)(`sets page %s with flatten=${flatten} via sync`, async (geometry, height) => {
            const argv = ["-size", "4x3", "xc:red", "-crop", "3x2+1+1", "-set", "page", geometry,
                ...(flatten ? ["-background", "black", "-flatten"] : []), "-format", "%wx%h|%g;", "info:"];
            let stdout = "", stderr = "", exitCode: number;
            {
                ({ exitCode, stdout, stderr } = runConvertCliSync(argv, new Map()));
            }
            expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
            expect(stdout).toBe(flatten ? `25x${height}|25x${height}+0+0;` : `3x2|25x${height}+1+1;`);
        });
    }
