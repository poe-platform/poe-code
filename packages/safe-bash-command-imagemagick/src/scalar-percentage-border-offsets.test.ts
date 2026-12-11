import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        ["1%+1+1", 3], ["1%+0+0", 3], ["2%+1+1", 3],
        ["200%+1+1", 3], ["1%+1", 3], ["1+1+1%", 3],
        ["1%", 0], ["1x1%+1+1", 0],
    ] as const)(`border %s matches native scalar percentage geometry (sync)`, async (geometry, thickness) => {
        const pixels = Uint8Array.from({ length: 36 }, (_, i) => i * 7);
        const header = new TextEncoder().encode("P6\n4 3\n255\n");
        const input = new Uint8Array([...header, ...pixels]);
        const files = new Map([["/grid.ppm", input]]);

        const argv = ["/grid.ppm", "-bordercolor", "black", "-border", geometry,
            "-format", "%wx%h", "-write", "info:/dimensions", "-depth", "8", "rgb:/output"];

        const result = runMagickCliSync(argv, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr })
            .toEqual({ exitCode: 0, stderr: "" });
        const width = 4 + thickness * 2, height = 3 + thickness * 2;
        const dimensions = files.get("/dimensions")!;
        expect(new TextDecoder().decode(dimensions)).toBe(`${width}x${height}`);
        const output = files.get("/output")!;
        const expected = new Uint8Array(width * height * 3);
        for (let y = 0; y < 3; y++) {
            expected.set(pixels.subarray(y * 12, (y + 1) * 12), ((y + thickness) * width + thickness) * 3);
        }
        expect(output).toEqual(expected);
    });
