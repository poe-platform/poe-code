import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    for (const separator of ["X", "x"]) {
        it.each([
            ["-sigmoidal-contrast", "0b54b10cbaf7e3eb3f"],
            ["+sigmoidal-contrast", "144d79177ec9a0ac42"]
        ])(`sync: matches native %s 5${separator}40%% pixels`, async (option, expected) => {
            // Native ImageMagick 7.1.2-35 Q16-HDRI, with either separator.
            const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
            const sentinel = new TextEncoder().encode("KEEP");
            const files = new Map([["/a.ppm", input], ["/out", sentinel]]);

            const argv = ["/a.ppm", option, `5${separator}40%`, "-depth", "8", "rgb:/out"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }
