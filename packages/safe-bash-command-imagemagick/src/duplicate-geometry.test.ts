import { expect, it } from "vitest";
import { runMagickCliSync } from "./index.js";

    // Byte-for-byte results from native ImageMagick, including the integer controls.
    it.each([
        ["2%", 2], ["(1)", 0], ["1 2", 1], ["2!", 2], ["2/1", 2], ["2x2+1+1", 2],
        ["+2+1", 2], ["+2-1", 2], ["+2+1,0", 2], ["+2-1,0", 2], ["+2", 2],
        ["2", 2], ["0", 0], ["2foo", null], ["2+0", null], ["2-0", null], ["2+1", null], ["2+1,0", null]
    ] as const)(`sync: duplicate '%s' preserves native status and destination bytes`, async (count, repeats) => {
        const keep = new TextEncoder().encode("KEEP");

        const files = new Map([["out", keep]]);
        const args = ["xc:red", "xc:lime", "xc:blue", "xc:white", "-duplicate", count, "+append", "-depth", "8", "rgb:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(repeats === null ? 1 : 0);
        if (repeats !== null) expect(result.stderr).toBe("");
        const output = files.get("out")!;
        const repeatedPixel = count.endsWith(",0") ? [255, 0, 0] : [255, 255, 255];
        expect([...output]).toEqual(repeats === null ? [...keep] : [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, ...Array(repeats).fill(repeatedPixel).flat()]);
    });
