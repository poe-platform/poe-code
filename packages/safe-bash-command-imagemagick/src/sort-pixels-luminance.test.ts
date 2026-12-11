import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick Q16-HDRI: luminance only decodes gamma in sRGB/Gray.
const cases = ["HSL", "HWB", "sRGB", "RGB"].flatMap(space =>
    ["Rec709Luminance", "Rec709Luma", "Rec601Luminance", "Rec601Luma"].map(method => ({ space, method })));

    it.each(cases)(`sync: sorts $space pixels by $method`, async ({ space, method }) => {
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const args = ["xc:#d0309080", "xc:#a0101080", "+append", "-colorspace", space,
            "-intensity", method, "-sort-pixels", "-colorspace", "sRGB", "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe("a0101080d0309080");
    });
