import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    for (const format of ["info", "PNG32"] as const) {
        it.each([
            ["4x3#", 4, 3, 1],
            ["3#x3", 3, 3, 2],
            ["4#", 4, 1, 1],
            ["4x3", 4, 3, 1],
            ["3x3", 3, 3, 2],
            ["4", 4, 1, 1],
        ] as const)(`preserves native trim minimum dimensions with %s (sync, ${format})`, async (size, width, height, left) => {
            // ImageMagick 7.1.2-35 Q16-HDRI: two red pixels on a 5x4 white canvas.
            const pixels = Array.from({ length: 20 }, (_, index) => index === 7 || index === 8 ? [255, 0, 0] : [255, 255, 255]);
            const input = new Uint8Array([...new TextEncoder().encode("P6\n5 4\n255\n"), ...pixels.flat()]);
            const files = new Map([["/in.ppm", input]]);

            const argv = ["/in.ppm", "-define", `trim:minSize=${size}`, "-trim", "-format", "%wx%h %g", `${format}:/out`];

            let stderr = "";
            const result = runMagickCliSync(argv, files);
            if (typeof result.stderr === "string") stderr = result.stderr;
            expect(result.exitCode, stderr).toBe(0);
            expect(stderr).toBe("");
            const output = files.get("/out")!;
            if (format === "info") expect(new TextDecoder().decode(output)).toBe(`${width}x${height} 5x4+${left}+1`);
            else {
                const decoded = decodeImage(output);
                expect([decoded.width, decoded.height]).toEqual([width, height]);
                const expected = [];
                for (let y = 1; y < 1 + height; y++) for (let x = left; x < left + width; x++) expected.push(...pixels[y * 5 + x]!, 255);
                expect(decoded.data).toEqual(new Uint8Array(expected));
            }
        });
    }
