import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: disassociated alpha does not distinguish colors.

    it.each([
        { operations: ["-alpha", "disassociate", "-clamp"], expected: "1:1" },
        { operations: ["-alpha", "disassociate", "-depth", "1"], expected: "1:1" },
        { operations: ["-alpha", "disassociate", "-clamp", "-unique-colors"], expected: "1:1" },
        { operations: ["-alpha", "disassociate"], expected: "2:2" },
        { operations: ["-alpha", "disassociate", "-clamp", "-alpha", "activate"], expected: "2:2" },
    ])(`sync: counts colors after $operations`, async ({ operations, expected }) => {
        const argv = ["xc:#ffffffff", "xc:#8ab9cd80", "+append", ...operations, "-format", "%k:%[colors]", "info:"];
        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expected);
    });
