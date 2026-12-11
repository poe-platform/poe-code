import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 expands the geometry for each image in the list.

    it.each([
        { geometry: "%[fx:w]x%[fx:h]", siblings: false, borders: [[3, 2]], info: "9x6|9x6+0+0;" },
        { geometry: "3x2", siblings: false, borders: [[3, 2]], info: "9x6|9x6+0+0;" },
        { geometry: "%[fx:t+2]x2", siblings: true, borders: [[2, 2], [3, 2]], info: "7x6|7x6+0+0;11x5|11x5+0+0;" },
        { geometry: "%[fx:u[1].w]x2", siblings: true, borders: [[5, 2], [5, 2]], info: "13x6|13x6+0+0;15x5|15x5+0+0;" },
        { geometry: "4x3", siblings: true, borders: [[4, 3], [4, 3]], info: "11x8|11x8+0+0;13x7|13x7+0+0;" },
    ])(`sync: expands $geometry (siblings: $siblings)`, async ({ geometry, siblings, borders, info }) => {
        for (const format of ["info", "rgb"]) {
            const input = Uint8Array.from({ length: 18 }, (_, index) => index + 1);
            const files = new Map([["/in.rgb", input]]);

            const args = ["-size", "3x2", "-depth", "8", "rgb:/in.rgb",
                ...(siblings ? ["-size", "5x1", "xc:red"] : []), "-border", geometry,
                "-format", "%wx%h|%g;", `${format}:/out`];

            const result = runMagickCliSync(args, files);
            expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
            const output = files.get("/out")!;
            if (format === "info") {
                expect(new TextDecoder().decode(output)).toBe(info);
                continue;
            }
            const expected: number[] = [];
            for (const [index, [left, top]] of borders.entries()) {
                const width = index === 0 ? 3 : 5, height = index === 0 ? 2 : 1;
                for (let y = -top!; y < height + top!; y++) for (let x = -left!; x < width + left!; x++) {
                    if (x < 0 || x >= width || y < 0 || y >= height) expected.push(223, 223, 223);
                    else if (index === 1) expected.push(255, 0, 0);
                    else expected.push(...input.subarray((y * width + x) * 3, (y * width + x + 1) * 3));
                }
            }
            expect(output).toEqual(Uint8Array.from(expected));
        }
    });
