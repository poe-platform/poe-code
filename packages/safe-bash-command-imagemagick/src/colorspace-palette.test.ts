import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: converting Gray/RGB palettes to sRGB promotes storage.

    for (const space of ["Gray", "RGB", "sRGB"]) {
        it.each([
            { quantize: true, convert: true },
            { quantize: true, convert: false },
            { quantize: false, convert: true },
        ])(`sync: ${space} palette quantize=$quantize, convert=$convert`, async ({ quantize, convert }) => {
            const args = ["xc:#b03010", "xc:#302010", "xc:#505080", "xc:#a07070", "xc:#d0d020", "+append",
                "-colorspace", space, ...(quantize ? ["+dither", "-colors", "2"] : []),
                ...(convert ? ["-colorspace", "sRGB"] : []), "-format", "%r|%k", "info:out"];

            const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("out")!;
            const indexed = quantize && (!convert || space === "sRGB");
            expect(new TextDecoder().decode(output)).toBe(`${indexed ? "PseudoClass" : "DirectClass"} ${convert ? "sRGB" : space} |${quantize ? 2 : 5}`);
        });
    }
