import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference pixels, RGBA16 big-endian.

    it.each([
        { terms: "1,1,0,1", expected: "17193e3e59587070" },
        { terms: "0,1,1,1", expected: "b5b768642925cfcf" },
        { terms: "0.25,1,0.75,1", expected: "94ca5ddc3900b7f7" },
        { source: "xc:#173e5970", expected: "17193e3e59587070" },
        { source: "xc:#b56829cf", expected: "b5b768642925cfcf" },
    ])(`sync: preserves Lab precision for $terms $source`, async ({ terms, source, expected }) => {
        const argv = source ? [source, "-colorspace", "Lab"] : [
            "(", "xc:#173e5970", "-colorspace", "Lab", ")",
            "(", "xc:#b56829cf", "-colorspace", "Lab", ")", "-poly", terms!,
        ];
        argv.push("-colorspace", "sRGB", "-depth", "16", "-endian", "MSB", "rgba:-");

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
