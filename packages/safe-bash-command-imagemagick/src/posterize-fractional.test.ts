import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI retains the middle level at 32767.5.

    it.each([
        [[], "0.5/0.5/0"],
        [["-channel", "R", "-threshold", "32767.75", "-separate", "+channel"], "0/0/0"],
        [["-channel", "R", "-threshold", "32767", "-separate", "+channel"], "1/1/1"],
        [["-channel", "R", "-threshold", "32768", "-separate", "+channel"], "0/0/0"]
    ] as const)(`sync: retains fractional posterization before %j`, async (operations, expected) => {
        const args = ["xc:#804020", "-colorspace", "sRGB", "+dither", "-posterize", "3", ...operations,
            ...(operations.length ? ["-depth", "8", "-write", "gray:/out.gray"] : []),
            "-format", "%[fx:r]/%[fx:g]/%[fx:b]", "info:-"];

        const files = new Map<string, Uint8Array>();

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        if (operations.length) {
            const output = files.get("/out.gray")!;
            expect([...output]).toEqual([expected === "1/1/1" ? 255 : 0]);
        }
        expect((result.stdout)).toBe(expected);
    });
