import { expect, it } from "vitest";

import { parseMagickGeometry, runMagickCliSync } from "./index.js";

it.each([["+", 0], ["-", -0]] as const)("parses an empty first %s offset without losing dimensions", (sign, x) => {
    expect(parseMagickGeometry(`1x2${sign}`)).toMatchObject({
        width: 1, height: 2, x, y: 0, hasOffset: true, hasYOffset: false,
    });
});

// Native ImageMagick 7.1.2-35 Q16-HDRI keeps the rectangle for a sign-only first offset.

    for (const geometry of ["1x2+", "1x2-", "1x2", "1x2+0"]) {
        it.each([
            ["-splice", "4x4", false],
            ["-chop", "3x2", true],
            ["-shave", "3x2", true],
        ] as const)(`preserves dimensions for %s ${geometry} (sync)`, async (operation, expected, warns) => {
            const sentinel = new TextEncoder().encode("KEEP");
            const files = new Map([["out", sentinel]]);

            const args = ["-size", "3x2", "xc:red", operation, geometry, "-format", "%wx%h", "info:out"];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe(warns ? `magick: geometry does not contain image '${operation === "-shave" ? "red" : geometry}'\n` : "");
            const output = files.get("out")!;
            expect(new TextDecoder().decode(output)).toBe(expected);
        });
    }
