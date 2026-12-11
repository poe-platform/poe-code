import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const format of ["info", "rgb"] as const) {
        it.each([
            [["-define", "trim:minSize=4x3pt"], 2, 1, 2],
            [["-define", "trim:minSize=4x3junk"], 2, 1, 2],
            [["-define", "trim:minSize=4x3~"], 2, 1, 2],
            [["-define", "trim:minSize=4x3", "-set", "option:trim:minSize", "4x3pt"], 2, 1, 2],
            [["-set", "artifact:trim:minSize", "4x3junk"], 2, 1, 2],
            [["-define", "trim:minSize=4x3"], 4, 3, 1],
            [[], 2, 1, 2],
        ] as const)(`ignores the entire malformed trim minimum %j (sync, ${format})`, async (options, width, height, left) => {
            // Native ImageMagick 7.1.2-35 Q16-HDRI: two red pixels on a white 5x4 canvas.
            const pixels = Array.from({ length: 20 }, (_, index) => index === 7 || index === 8 ? [255, 0, 0] : [255, 255, 255]);
            const input = new Uint8Array([...new TextEncoder().encode("P6\n5 4\n255\n"), ...pixels.flat()]);
            const files = new Map([["/in.ppm", input]]);

            const argv = ["/in.ppm", ...options, "-trim", "-format", "%wx%h %g", "-depth", "8", `${format}:/out`];

            let stderr = "";
            const result = runMagickCliSync(argv, files);
            if (typeof result.stderr === "string") stderr = result.stderr;
            expect(result.exitCode, stderr).toBe(0);
            expect(stderr).toBe("");
            const output = files.get("/out")!;
            if (format === "info") expect(new TextDecoder().decode(output)).toBe(`${width}x${height} 5x4+${left}+1`);
            else {
                const expected = [];
                for (let y = 1; y < 1 + height; y++) for (let x = left; x < left + width; x++) expected.push(...pixels[y * 5 + x]!);
                expect(output).toEqual(new Uint8Array(expected));
            }
        });
    }
