import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: Gray shadows discard disassociated alpha;
// sRGB shadows retain it. Off and Deactivate remain distinct in both spaces.

for (const space of ["Gray", "sRGB"])
for (const background of ["#a135f5", "black"])
for (const opacity of [100, 45]) {
    it.each([
        { alpha: [], opaque: false },
        { alpha: ["-alpha", "disassociate"], opaque: space === "Gray" },
        { alpha: ["-alpha", "off"], opaque: true },
        { alpha: ["-alpha", "deactivate"], opaque: false },
        { alpha: ["-alpha", "disassociate", "-alpha", "on"], opaque: true },
    ])(`sync: ${space} ${background} shadow at ${opacity}% after $alpha`, async ({ alpha, opaque }) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["xc:#345caa80", "-colorspace", space, ...alpha, "-background", background,
            "-shadow", `${opacity}x0+0+0`, "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        const expectedAlpha = opaque ? opacity === 100 ? "ff" : "73" : opacity === 100 ? "80" : "3a";
        expect(Buffer.from(output).toString("hex")).toBe((background === "black" ? "000000" : "a135f5") + expectedAlpha);
    });
}
