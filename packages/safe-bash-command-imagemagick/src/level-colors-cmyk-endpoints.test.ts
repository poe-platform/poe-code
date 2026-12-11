import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: endpoint inks are used directly, even on sRGB.
const cases = [
    { options: [], operator: "+level-colors", colors: "cmyk(0%,50%,100%,20%),white", expected: "34aeffff" },
    { options: [], operator: "-level-colors", colors: "cmyk(0%,50%,100%,20%),white", expected: "34000000" },
    { options: [], operator: "+level-colors", colors: "black,cmyk(0%,50%,100%,20%)", expected: "002eaaff" },
    { options: [], operator: "-level-colors", colors: "black,cmyk(0%,50%,100%,20%)", expected: "ffb8aa00" },
    { options: [], operator: "+level-colors", colors: "#0080ff,white", expected: "34aeffff" },
    { options: [], operator: "+level-colors", colors: "#cc6600,white", expected: "d69daaff" },
    { options: ["-colorspace", "CMYK"], operator: "+level-colors", colors: "cmyk(0%,50%,100%,20%),white", expected: "b1baff22ff" },
    { options: ["-colorspace", "CMYK"], operator: "+level-colors", colors: "cmyk(0%,50%,100%,0%),white", expected: "b1baff00ff" },
    { options: ["-colorspace", "CMYK"], operator: "-level-colors", colors: "cmyk(0%,50%,100%,20%),white", expected: "b100000000" },
    { options: ["-colorspace", "CMYK"], operator: "+level-colors", colors: "black,cmyk(0%,50%,100%,20%)", expected: "003b0011ff" },
    { options: ["-colorspace", "CMYK"], operator: "-level-colors", colors: "black,cmyk(0%,50%,100%,20%)", expected: "ffea00ff00" },
    { options: ["-colorspace", "CMYK", "-channel", "K"], operator: "+level-colors", colors: "cmyka(0%,50%,100%,20%,0.25),white", expected: "b175002280" },
    { options: ["-colorspace", "CMYK", "-channel", "A"], operator: "+level-colors", colors: "cmyka(0%,50%,100%,20%,0.25),white", expected: "b1750055a0" },
    { options: [], operator: "+level-colors", colors: "cmyka(0,127.5,255,51,0.25),white", expected: "34aeffa0" },
];

    it.each(cases)(`sync: $options $operator '$colors' matches native endpoint bytes`, async ({ options, operator, colors, expected }) => {
        const files = new Map<string, Uint8Array>();

        const output = options.includes("CMYK") ? "cmyka" : "rgba";
        const argv = ["xc:#345caa80", ...options, operator, colors, "-depth", "8", `${output}:${"/out.raw"}`];

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect("stderr" in result ? result.stderr : stderr).toBe("");
        const bytes = files.get("/out.raw")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
