import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI preserves both arithmetic round trips.

    for (const [first, second] of [["subtract", "add"], ["add", "subtract"]] as const) {
        it.each([false, true])(`sync: restores pixels after ${first} with brightness-contrast enabled=%s`, async adjustment => {
            const input = new TextEncoder().encode("P3\n3 1\n255\n15 80 145 17 152 231 195 208 65\n");
            const sentinel = new TextEncoder().encode("KEEP");
            const files = new Map([["a.ppm", input], ["out", sentinel]]);

            const argv = ["a.ppm", "-evaluate", first, "20%",
                ...(adjustment ? ["-brightness-contrast", "0"] : []),
                "-evaluate", second, "20%", "-endian", "MSB", "-depth", "8", "rgb:out"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("out")!;
            expect([...output]).toEqual([15, 80, 145, 17, 152, 231, 195, 208, 65]);
        });
    }
