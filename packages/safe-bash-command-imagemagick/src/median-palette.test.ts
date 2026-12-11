import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Buffer.concat([
    Buffer.from("P6\n5 3\n255\n"),
    Buffer.from(Array.from({ length: 45 }, (_, i) => (i * 73 + 19) % 256)),
]);

// Native ImageMagick promotes indexed images after either median spelling.

    it.each([
        { operations: [], expected: "PseudoClass sRGB " },
        { operations: ["-median", "3"], expected: "DirectClass sRGB " },
        { operations: ["-statistic", "Median", "3"], expected: "DirectClass sRGB " },
    ])(`sync: indexed image $operations`, async ({ operations, expected }) => {
        const args = ["-quiet", "/in.ppm", "-colors", "16", ...operations, "-format", "%r", "info:"];

        const stdout: Uint8Array[] = [];
        let stderr = "";
        let exitCode: number;
        {
            const files = new Map<string, Uint8Array>([["/in.ppm", input]]);
            const result = runMagickCliSync(args, files);
            exitCode = result.exitCode;
            stderr = result.stderr;
            stdout.push(result.stdoutBytes ?? new TextEncoder().encode(result.stdout));
        }
        expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        expect(Buffer.concat(stdout).toString()).toBe(expected);
    });
