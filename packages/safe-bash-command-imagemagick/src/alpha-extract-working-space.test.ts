import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI raw RGBA output.

    it.each([
        { space: "HSL", extract: true, expected: "3c844fff" },
        { space: "HSB", extract: true, expected: "3c6045ff" },
        { space: "Lab", extract: true, expected: "00829eff" },
        { space: "CMYK", extract: true, expected: "636363ff" },
        { space: "sRGB", extract: true, expected: "606060ff" },
        { space: "HSL", extract: false, expected: "80382060" },
        { space: "CMYK", extract: false, expected: "80382060" },
    ])(`sync: $space alpha extraction=$extract before sRGB conversion`, async ({ space, extract, expected }) => {
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const argv = ["xc:#80382060", "-colorspace", space, ...(extract ? ["-alpha", "extract"] : []),
            "-colorspace", "sRGB", "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
