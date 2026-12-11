import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

for (const operation of [[], ["-flatten"], ["-layers", "flatten"], ["-layers", "merge"], ["-mosaic"], ["-layers", "mosaic"]])
for (const raw of [false, true]) {
    it(`sync ${operation.join(" ") || "control"} retains resolution and pixels (raw: ${raw})`, async () => {
        const files = new Map([["out", new TextEncoder().encode("KEEP")]]);

        const args = ["xc:#3070b080", "-units", "PixelsPerInch", "-density", "123x87", ...operation,
            ...(raw ? ["-colorspace", "sRGB", "-depth", "8", "rgba:out"]
                : ["-format", "%[colorspace] %x %y %U %[gamma] <%l> <%[custom:key]>", "info:out"])];
        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("out")!;
        // Native ImageMagick 7.1.2-35: composited RGBA8 and effective resolution.
        if (raw) expect(Array.from(output)).toEqual(operation.length ? [151, 183, 215, 255] : [48, 112, 176, 128]);
        else expect(new TextDecoder().decode(output)).toBe("sRGB 123 87 PixelsPerInch 0.454545 <> <>");
    });
}
