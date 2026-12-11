import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        ["8x7", "8x7+3+4"],
        ["A4", "595x842+3+4"],
        ["8x7+0+0", "8x7+0+0"],
        ["8x7+1", "8x7+1+0"],
    ])(`sync: -page %s after -repage preserves only omitted origins`, async (page, expected) => {
        const input = Uint8Array.from([...new TextEncoder().encode("P5\n5 3\n255\n"),
            ...Array.from({ length: 15 }, (_, i) => 17 + 13 * i)]);
        const files = new Map([["/in.pgm", input]]);

        const args = ["/in.pgm", "-repage", "9x8+3+4", "-page", page,
            "-format", "%wx%h:%Wx%H%X%Y", "info:"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(`5x3:${expected}`);
    });
