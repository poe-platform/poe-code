import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// RGB bytes from ImageMagick 7.1.2-35 Q16-HDRI.
for (const [space, sharpen, blur] of [
    ["Lab", "4060708e9b83", "40607073857d"],
    ["HSL", "344666809080", "4c7779809080"],
    ["DisplayP3", undefined, "40607072867d"],
    ["LCH", undefined, "4060706e877b"],
    ["HSV", undefined, "4c7577809080"],
    ["XYZ", undefined, "40607076887d"],
    ["sRGB", "4060708f9b84", "40607072867d"]
]) {
    for (const [option, expected] of [["", "406070809080"], ["-adaptive-sharpen", sharpen], ["-adaptive-blur", blur]]) {
        if (!expected) continue;

            it(`${space} ${option || "round trip"} preserves working colors (sync)`, async () => {
                const files = new Map<string, Uint8Array>();

                const argv = ["xc:#406070", "xc:#809080", "+append", "-colorspace", space!, ...(option ? [option, "1x1"] : []), "-colorspace", "sRGB", "-depth", "8", "rgb:/out"];

                const result = runMagickCliSync(argv, files);
                expect(result.exitCode).toBe(0);
                const output = files.get("/out")!;
                expect(Buffer.from(output).toString("hex")).toBe(expected);
            });

    }
}
