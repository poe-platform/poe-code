import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick rejects scalar widths with offsets before writing the output.

    it.each([
        ["3+1+1", 1, "4b454550"],
        ["3+1", 1, "4b454550"],
        ["8+1+1", 1, "4b454550"],
        ["bogus", 1, "4b454550"],
        ["+1+1", 0, "00"],
        ["3x2+1+1", 0, "00202890b0b8c0e0e8"],
    ] as const)(`validates chop %s without overwriting on failure (sync)`, async (geometry, exitCode, expected) => {
        const input = new Uint8Array([...new TextEncoder().encode("P5\n6 5\n255\n"), ...Uint8Array.from({ length: 30 }, (_, i) => i * 8)]);
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["in.pgm", input], ["out", sentinel]]);

        const args = ["in.pgm", "-chop", geometry, "-depth", "8", "gray:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(exitCode);
        expect(result.stderr).toBe(exitCode ? `magick: invalid argument for option '-chop': ${geometry}\n` : "");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
