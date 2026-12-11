import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Captured with ImageMagick 7.1.2-35 Q16-HDRI.

    it.each([
        { terms: "0,1,1,1", second: [], output: ["+channel", "-colorspace", "sRGB", "-depth", "8", "rgb:/out"], expected: "337fbf" },
        { terms: "0,1,1,1", second: [], output: ["-format", "%[colorspace]", "info:/out"], expected: "CMYK" },
        { terms: "1,1", second: [], output: ["+channel", "-colorspace", "sRGB", "-depth", "8", "rgb:/out"], expected: "336699" },
        { terms: "0,1,1,1", second: ["-colorspace", "CMYK"], output: ["+channel", "-colorspace", "sRGB", "-depth", "8", "rgb:/out"], expected: "cc8040" },
    ])(`sync: accumulates mixed CMYK/sRGB sources for $terms, $second and $output`, async ({ terms, second, output, expected }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["(", "xc:#336699", "-colorspace", "CMYK", ")",
            "(", "xc:#cc8040", ...second, ")", "-poly", terms, ...output];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("/out")!;
        expect(Buffer.from(bytes).toString(output[0] === "-format" ? "utf8" : "hex")).toBe(expected);
    });
