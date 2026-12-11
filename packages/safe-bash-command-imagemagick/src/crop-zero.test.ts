import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = new Uint8Array([...new TextEncoder().encode("P6\n3 2\n255\n"), ...Array.from({ length: 18 }, (_, i) => i + 10)]);

    it.each([
        ["0x0+1+0", "2x2:3x2+1+0;", [1, 2, 4, 5]],
        ["0x1+1+0", "2x1:3x2+1+0;", [1, 2]],
        ["1x0+1+0", "1x2:3x2+1+0;", [1, 4]],
        ["x1+1+0", "2x1:3x2+1+0;", [1, 2]],
        ["1x+1+0", "1x2:3x2+1+0;", [1, 4]],
    ] as const)(`uses full axes for zero or omitted crop dimensions (sync): %s`, async (geometry, metadata, indices) => {
        for (const output of ["info", "rgb"] as const) {
            const args = ["/in.ppm", "-crop", geometry,
                ...(output === "info" ? ["-format", "%wx%h:%g;", "info:"] : ["-depth", "8", "rgb:/out.rgb"])];

            const files = new Map<string, Uint8Array>([["/in.ppm", input]]);

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            if (output === "info") expect(result.stdout).toBe(metadata);
            else expect(files.get("/out.rgb"))
                .toEqual(Uint8Array.from(indices.flatMap(index => [10 + index * 3, 11 + index * 3, 12 + index * 3])));
        }
    });
