import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, including alpha after explicit sRGB conversion.
const cases = [
    { space: "HSL", filter: true, expected: "1f364e5f627fa1b398aac8e1" },
    { space: "Lab", filter: true, expected: "2534455f6e7e91b39aaac6e1" },
    { space: "sRGB", filter: true, expected: "2636465f708093b39aaac6e1" },
    { space: "HSL", filter: false, expected: "102030128090a093a0b0d0b5" },
    { space: "Lab", filter: false, expected: "102030128090a093a0b0d0b5" },
];

    it.each(cases)(`sync: preserves $space mean-shift results after conversion (filter=$filter)`, async ({ space, filter, expected }) => {
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const args = ["xc:#10203012", "xc:#8090a093", "xc:#a0b0d0b5", "+append", "-colorspace", space,
            ...(filter ? ["-mean-shift", "3x3+150%"] : []), "+channel", "-colorspace", "sRGB", "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
