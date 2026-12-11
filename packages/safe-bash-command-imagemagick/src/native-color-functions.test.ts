import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-31 Q16-HDRI reference output.
const cases = [
    ["lch(50,40,120)", "LCH 8000A828F878"],
    ["oklch(0.5,0.1,120)", "Oklch 8000199AFFFF"],
    ["oklab(0.5,0.1,-0.1)", "Oklab 0148801A7FE6"],
    ["luv(50,20,30)", "Luv 323214141E1E"],
    ["xyz(0.2,0.3,0.4)", "XYZ 0033004D0067"],
    ["hsi(120,100%,50%)", "HSI 7878FFFF8000"],
    ["cmy(10%,20%,30%)", "CMY 199A33334CCD"],
    ["ycbcr(50%,50%,50%)", "YCbCr 800080008000"],
    ["yuv(0.5,0.1,0.1)", "YUV 0081001A001A"],
    ["device-gray(0.5)", "Gray 800080008000"],
    ["device-rgb(1,0,0)", "RGB FFFF00000000"],
    ["device-cmyk(0.1,0.2,0.3,0.4)", "CMYK 199A33334CCD6666"],
    ["hsla(120,50%,50%,50%)", "sRGB 4000BFFF4000FFFF"],
    ["lab(50,20,-30)", "CIELab 8000941461E2"],
    ["hsl(120,50%,50%)", "sRGB 4000BFFF4000"],
    ["hwb(120,10%,20%)", "sRGB 199ACCCC199A"],
    ["cmyk(10%,20%,30%,40%)", "CMYK 199A33334CCD6666"],
    ["device-gray(50%)", "Gray 800080008000"],
    ["device-rgb(100%,0%,50%)", "RGB FFFF00008000"],
    ["device-cmyk(10%,20%,30%,40%)", "CMYK 199A33334CCD6666"],
    ["hsla(120,50%,50%,0.25%)", "sRGB 4000BFFF4000A333"],
    ["LCH(50,40,120)", "LCH 8000A828F878"],
].map(([name, text]) => ({ name, text, args: [`xc:${name}`, "-format", "%[colorspace] %[hex:p{0,0}]", "info:/out"] }));

    it.each(cases)(`sync: $name`, async test => {
        const files = new Map<string, Uint8Array>();

        let stderr = "";
        const result = runConvertCliSync(test.args, files);
        if (typeof result.stderr === "string") stderr = result.stderr;
        const output = files.get("/out")!;
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(new TextDecoder().decode(output)).toBe(test.text);
    });
