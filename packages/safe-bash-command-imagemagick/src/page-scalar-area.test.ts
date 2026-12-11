import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 treats a scalar page size ending in @ as a width.

    for (const geometry of ["6@", "6"]) {
        it.each([
            { options: ["-repage", geometry], expected: "3x2|6x6+1+1;", flatten: false },
            { options: ["-set", "page", geometry], expected: "3x2|6x3+1+1;", flatten: false },
            { options: ["-set", "page", geometry, "-background", "black", "-flatten"], expected: "6x3|6x3+0+0;", flatten: true },
        ])(`sync: retains scalar width for $options`, async ({ options, expected, flatten }) => {
            const files = new Map<string, Uint8Array>();

            const args = ["-size", "4x3", "xc:red", "-crop", "3x2+1+1", ...options,
                "-depth", "8", "-write", "rgba:/pixels", "-format", "%wx%h|%g;", "info:"];

            const result = runMagickCliSync(args, files);
            expect({ ...result, stdout: result.stdout, stderr: result.stderr })
                .toEqual({ exitCode: 0, stdout: expected, stderr: "" });
            const pixels = files.get("/pixels")!;
            expect(Buffer.from(pixels).toString("hex")).toBe(flatten
                ? "000000ff".repeat(6) + ("000000ff" + "ff0000ff".repeat(3) + "000000ff".repeat(2)).repeat(2)
                : "ff0000ff".repeat(6));
        });
    }
