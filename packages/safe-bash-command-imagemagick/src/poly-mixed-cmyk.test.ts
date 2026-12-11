import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: even an input without a polynomial term
// selects CMYK output, where the first image's RGB samples become CMY inks.

for (const width of [1, 513]) {
    it.each([
        { first: false, second: true, space: "CMYK", rgb: "cc9966" },
        { first: false, second: false, space: "sRGB", rgb: "336699" },
        { first: true, second: true, space: "CMYK", rgb: "336699" },
    ])(`sync, width=${width}: CMYK inputs $first/$second`, async ({ first, second, space, rgb }) => {
        for (const report of [true, false]) {

            const files = new Map<string, Uint8Array>();

            const args = ["-size", `${width}x1`, "(", "xc:#336699", ...(first ? ["-colorspace", "CMYK"] : []), ")",
                "(", "xc:#cc8040", ...(second ? ["-colorspace", "CMYK"] : []), ")", "-poly", "1,1",
                ...(report ? ["-format", "%[colorspace]", "info:-"] : ["+channel", "-colorspace", "sRGB", "-depth", "8", "rgb:-"])];
            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = report && true && typeof result.stdout === "string" ? Buffer.from(result.stdout)
                : "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
            expect(Buffer.from(output).toString(report ? "utf8" : "hex")).toBe(report ? space : rgb.repeat(width));
        }
    });
}
