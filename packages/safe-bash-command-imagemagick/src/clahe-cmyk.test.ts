import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, all C/M/Y/K/alpha samples from the reported strips.

    it.each([
        [["xc:#333333", "xc:#777777", "xc:#aaaaaa"], false, "000000ccff00000088ff00000055ff"],
        [["xc:#333333", "xc:#777777", "xc:#aaaaaa"], true, "00000088ff00000046ff00000024ff"],
        [["xc:red", "xc:lime", "xc:blue"], false, "00ffff00ffff00ff00ffffff0000ff"],
        [["xc:red", "xc:lime", "xc:blue"], true, "00ffe70affff00c41dffcbe70000ff"],
        [["xc:#33333340", "xc:#77777780", "xc:#aaaaaac0"], true, "0000008840000000468000000024c0"],
        [["xc:#ff000040", "xc:#00ff0080", "xc:#0000ffc0"], true, "00ffe70a40ff00c41d80cbe70000c0"],
    ] as const)(`updates CLAHE ink samples via sync: %j, filtered=%s`, async (inputs, filtered, expected) => {
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["out", sentinel]]);

        const argv = [...inputs, "+append", "-colorspace", "CMYK",
            ...(filtered ? ["-clahe", "2x2+16+2"] : []), "-depth", "8", "cmyka:out"];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
