import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: multiply working channels by four,
// posterize at three levels without dithering, then convert to sRGB RGBA8.

    for (const coder of ["rgba", "PNG32"] as const) {
        it.each([
            { space: "Lab", clamp: false, expected: "ff00ff80" },
            { space: "HSL", clamp: false, expected: "ff000080" },
            { space: "CMYK", clamp: false, expected: "ff800080" },
            { space: "Lab", clamp: true, expected: "ff5a0080" },
            { space: "HSL", clamp: true, expected: "ffffff80" },
            { space: "CMYK", clamp: true, expected: "00000080" },
            { space: "sRGB", clamp: false, expected: "80ffff80" },
        ])(`sync: ${coder} posterization preserves $space HDRI samples, clamp=$clamp`, async ({ space, clamp, expected }) => {
            const argv = ["-seed", "42", "xc:#124c9e40", "-colorspace", space,
                "-channel", space === "CMYK" ? "CMYK" : "RGB", "-evaluate", "Multiply", "4", "+channel",
                ...(clamp ? ["-clamp"] : []), "-dither", "None", "-posterize", "3",
                "-colorspace", "sRGB", "-depth", "8", `${coder}:${"/out"}`];

            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(coder === "PNG32" ? decodeImage(output).data : output).toString("hex")).toBe(expected);
        });
    }
