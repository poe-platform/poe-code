import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI; complete RGB8 rasters for three inline colors.
const cases = [
    { radius: "2 3", hex: "00613e80007f00535a" },
    { radius: "23", hex: "00613e80007f00535a" },
    { radius: "2", hex: "0c00f3cb1a00077d00" }
];

    it.each(cases)(`sync: matches native spread radius $radius`, async ({ radius, hex }) => {

        const files = new Map<string, Uint8Array>();
        const args = ["xc:red", "xc:green", "xc:blue", "+append", "-seed", "2", "-virtual-pixel", "tile", "-interpolate", "bilinear", "-spread", radius, "-depth", "8", "rgb:-"];
        const stdout: Uint8Array[] = [];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
        expect(Buffer.from(bytes).toString("hex")).toBe(hex);
    });
