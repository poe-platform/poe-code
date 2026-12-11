import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Exit statuses and RGBA bytes from ImageMagick 7.1.2-35 Q16-HDRI.

    for (const [inputs, options, space, expected] of [
        [["xc:red"], [], "bad", "KEEP"],
        [["xc:#b03010", "xc:#302010", "xc:#505080", "xc:#a07070", "xc:#d0d020", "+append"], ["+dither", "-colors", "2"], "bad", "KEEP"],
        [["xc:red"], [], "sRGB", "ff0000ff"],
        [["xc:red"], [], "Lab", "ff0000ff"],
        [["xc:#b03010", "xc:#302010", "xc:#505080", "xc:#a07070", "xc:#d0d020", "+append"], ["+dither", "-colors", "2"], "sRGB", "a85040ff706b3bff706b3bffa85040ffa85040ff"],
        [["xc:red"], [], "", "KEEP"],
        [["xc:red"], [], "sRgB", "ff0000ff"],
    ] as const) {
        it(`sync: validates -quantize ${JSON.stringify(space)} with ${options.join(" ") || "no reduction"}`, async () => {
            const sentinel = Buffer.from("KEEP");
            const files = new Map<string, Uint8Array>([["/out", sentinel]]);

            const args = [...inputs, "-quantize", space, ...options, "-depth", "8", "rgba:/out"];

            const result = runMagickCliSync(args, files);
            const output = files.get("/out")!;
            expect(Buffer.from(output)).toEqual(expected === "KEEP" ? sentinel : Buffer.from(expected, "hex"));
            expect(result.exitCode).toBe(expected === "KEEP" ? 1 : 0);
            expect(result.stderr).toEqual(expected === "KEEP"
                ? expect.stringContaining(`unrecognized colorspace '-quantize' '${space}'`) : "");
        });
    }
