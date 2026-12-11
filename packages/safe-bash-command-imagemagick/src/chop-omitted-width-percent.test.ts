import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        ["x25%", 0, true],
        ["x50%", 0, true],
        ["0x25%", 12, false],
        ["0x50%", 24, false],
        ["x1", 12, false],
    ] as const)(`distinguishes omitted percentage chop width: %s (sync)`, async (geometry, removedBytes, warns) => {
        const pixels = Uint8Array.from({ length: 36 }, (_, i) => (i * 53 + 9) % 256);
        const input = new Uint8Array([...new TextEncoder().encode("P6\n4 3\n255\n"), ...pixels]);
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["in.ppm", input], ["out", sentinel]]);

        const args = ["in.ppm", "-chop", geometry, "-depth", "8", "rgb:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe(warns ? `magick: geometry does not contain image '${geometry}'\n` : "");
        const output = files.get("out")!;
        expect(output).toEqual(pixels.slice(removedBytes));
    });
