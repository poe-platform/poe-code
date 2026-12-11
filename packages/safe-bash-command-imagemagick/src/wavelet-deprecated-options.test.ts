import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI rejects +wavelet-denoise before reading its threshold.
{

    const option = "+wavelet-denoise", threshold = "25%";
    it.each([
        { before: [], after: [threshold], position: 2 },
        { before: ["-repage", "13x9+2+3"], after: [threshold], position: 4 },
        { before: ["("], after: [threshold, ")"], position: 3 },
        { before: [], after: [], position: 2 }
    ])(`rejects ${option} at arg $position via sync without writing output`, async ({ before, after, position }) => {
        const input = new Uint8Array([...new TextEncoder().encode("P6\n7 5\n255\n"), ...Uint8Array.from({ length: 105 }, (_, i) => (i * 41 + 51) % 256)]);
        const original = new TextEncoder().encode("KEEP");
        const files = new Map([["in.ppm", input], ["out", original]]);

        for (const destination of ["rgb:out", "rgb:-"]) {
            const args = ["in.ppm", ...before, option, ...after, "-endian", "MSB", "-depth", "16", destination];

            const result = runConvertCliSync(args, files);
            expect(result).toEqual({ exitCode: 1, stdout: "", stderr: `magick: option deprecated, unable to execute '${option}' at CLI arg ${position}\n` });
            expect(files.get("out")).toEqual(original);
        }
    });

}
