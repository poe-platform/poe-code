import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI preserves both dimensions with #.

    for (const format of ["info", "rgba"]) for (const operation of ["-shave", "-border", "-frame"]) {
        it.each([
            ["1x2#", 2], ["1x2", 2], ["1#", 1], ["1", 1],
        ] as const)(`${operation} %s preserves the raster and page (sync, ${format})`, async (geometry, vertical) => {
            const keep = new TextEncoder().encode("KEEP");
            const files = new Map([["/out", keep]]);

            const args = ["-size", "9x7", "xc:red", "-repage", "11x9+2+1",
                "-bordercolor", "blue", "-mattecolor", "blue", operation, geometry,
                "-format", "%wx%h %W,%H,%X,%Y", "-depth", "8", `${format}:/out`];

            const result = runMagickCliSync(args, files);
            expect({ ...result, stdout: result.stdout, stderr: result.stderr })
                .toEqual({ exitCode: 0, stdout: "", stderr: "" });
            const output = files.get("/out")!;
            const direction = operation === "-shave" ? -1 : 1;
            const width = 9 + direction * 2, height = 7 + direction * vertical * 2;
            if (format === "info") {
                expect(new TextDecoder().decode(output)).toBe(`${width}x${height} ${width + 2},${height + 2},+2,+1`);
                return;
            }
            const expected: number[] = [];
            for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
                const sourceX = x - direction, sourceY = y - direction * vertical;
                const inside = sourceX >= 0 && sourceX < 9 && sourceY >= 0 && sourceY < 7;
                expected.push(inside ? 255 : 0, 0, inside ? 0 : 255, 255);
            }
            expect(Array.from(output)).toEqual(expected);
        });
    }
