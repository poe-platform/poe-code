import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI references for the inline color and 16-bit RGBA output.

    it.each([
        ["^15x25", "3b66abd6ffffb3de"],
        ["!15x25", "3b66abd6ffffb3de"],
        ["15x^25", "3b66abd6ffffb3de"],
        ["15x25^", "3b66abd6ffffb3de"],
        ["15x25", "3b66abd6ffffb3de"],
        ["0x25", "083378a3f92380ab"],
        ["15", "4c8ca0e0ffffa6e6"],
    ])(`sync: preserves brightness and contrast in %s`, async (geometry, expected) => {
        // Legacy convert queues initial operators until it reads the first image.
        const operation = ["xc:#267ada80", "-brightness-contrast", geometry];
        const argv = [...operation, "-depth", "16", "-endian", "MSB", "rgba:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(Buffer.from(result.stdoutBytes ?? result.stdout).toString("hex")).toBe(expected);
    });
