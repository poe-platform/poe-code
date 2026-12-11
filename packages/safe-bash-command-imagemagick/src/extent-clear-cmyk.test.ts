import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI clears all four CMYK inks, including black.

    for (const evaluate of [false, true]) it.each([
        { space: "CMYK", output: ["-depth", "8", "cmyka:-"], expected: "0000000000" },
        { space: "CMYK", output: ["-alpha", "off", "-colorspace", "sRGB", "-depth", "8", "rgb:-"], expected: "ffffff" },
        { space: "sRGB", output: ["-alpha", "off", "-depth", "8", "rgb:-"], expected: "000000" },
    ])(`sync: Clear extent in $space produces $expected (evaluate=${evaluate})`, async ({ space, output, expected }) => {
        const argv = ["xc:#b5267382", "-colorspace", space, ...(evaluate ? ["-evaluate", "Add", "0"] : []),
            "-background", "white", "-compose", "Clear", "-extent", "1x1", ...output];

        const stdout = "";
        const result = runMagickCliSync(argv, new Map());
        expect({ exitCode: result.exitCode, stderr: result.stderr })
            .toEqual({ exitCode: 0, stderr: "" });
        expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
            ? Buffer.from(result.stdoutBytes).toString("hex") : stdout).toBe(expected);
    });
