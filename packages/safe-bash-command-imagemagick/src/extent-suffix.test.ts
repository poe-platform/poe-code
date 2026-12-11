import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each(["6x5#", "6x5+2+1#", "6x5,", "6x5,2", "6x5", "6x5+2+1"])(
        `preserves extent dimensions before suffixes: %s (sync)`, async geometry => {
            // ImageMagick 7.1.2-35 reports the same dimensions and canvas for every case.
            for (const format of ["info", "rgba"]) {
                const sentinel = new TextEncoder().encode("KEEP");
                const files = new Map([["/out", sentinel]]);

                const argv = ["-size", "4x3", "xc:#4080c080", "-extent", geometry,
                    "-format", "%wx%h %W,%H,%X,%Y", "-depth", "8", `${format}:/out`];

                const result = runMagickCliSync(argv, files);
                expect(result.exitCode).toBe(0);
                expect(result.stderr).toBe("");
                const output = files.get("/out")!;
                if (format === "info") {
                    expect(new TextDecoder().decode(output)).toBe("6x5 6,5,+0,+0");
                } else {
                    const expected = new Uint8Array(6 * 5 * 4).fill(255);
                    const width = geometry.includes("+2+1") ? 2 : 4;
                    const height = geometry.includes("+2+1") ? 2 : 3;
                    for (let y = 0; y < height; y++) {
                        for (let x = 0; x < width; x++) expected.set([159, 191, 223, 255], (y * 6 + x) * 4);
                    }
                    expect(output).toEqual(expected);
                }
            }
        });
