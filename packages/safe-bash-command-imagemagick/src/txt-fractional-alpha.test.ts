import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";
import { srgbDepthEnumerationLine } from "./text-output.js";

// ImageMagick 7.1.2-35 Q16-HDRI: xc:rgba(32,64,128,ALPHA) -depth 16 txt:-.
const cases = [
    ["0.5", "32768", "8000"],
    ["0.25", "16384", "4000"],
    ["0", "0", "0000"],
    ["1", "65535", "FFFF"],
];

    it.each(cases)(`sync TXT preserves fractional alpha %s in its color annotation`, async (alpha, sample, hex) => {
        const args = [`xc:rgba(32,64,128,${alpha})`, "-depth", "16", "txt:-"];

        let stdout = "", stderr = "";
        const result = runConvertCliSync(args, new Map());
        if (typeof result.stdout === "string") stdout = result.stdout;
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(stdout).toBe(`# ImageMagick pixel enumeration: 1,1,0,65535,srgba\n0,0: (8224,16448,32896,${sample})  #202040408080${hex}  srgba(32,64,128,${alpha})\n`);
    });

it("keeps encoded 16-bit alpha when no floating samples are available", () => {
    expect(srgbDepthEnumerationLine(0, 0, new Uint16Array([8224, 16448, 32896, 32768]), true, 16)).toBe(
        "0,0: (8224,16448,32896,32768)  #2020404080808000  srgba(32,64,128,0.500008)"
    );
});

it("quantizes alpha when explicitly reducing the output depth", () => {
    expect(srgbDepthEnumerationLine(0, 0, new Uint16Array([8224, 16448, 32896, 32768]), true, 8, new Float64Array([32, 64, 128, 127.5]))).toBe(
        "0,0: (32,64,128,128)  #20408080  srgba(32,64,128,0.501961)"
    );
});
