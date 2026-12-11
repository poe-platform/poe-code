import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: white mask pixels protect their destinations.

for (const colorspace of ["HSL", "Lab", "sRGB"])
        it.each([
            { name: "write mask", before: ["-write-mask", "/mask.pgm"], after: ["+write-mask"], expected: "123456123456fedcba" },
            { name: "region", before: ["-region", "1x1+1+0"], after: ["+region"], expected: "123456123456fedcba" },
            { name: "unprotected", before: [], after: [], expected: "fedcba1234568badcf" },
        ])(`sync rolls ${colorspace} with $name`, async ({ before, after, expected }) => {
            const mask = Buffer.concat([Buffer.from("P5\n3 1\n255\n"), Buffer.from([255, 0, 255])]);
            const files = new Map<string, Uint8Array>([["/mask.pgm", mask]]);

            const argv = ["xc:#123456", "xc:#8badcf", "xc:#fedcba", "+append",
                "-colorspace", colorspace, ...before, "-roll", "+1+0", ...after,
                "-colorspace", "sRGB", "-depth", "8", "rgb:/out"];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const bytes = files.get("/out")!;
            expect(Buffer.from(bytes).toString("hex")).toBe(expected);
        });
