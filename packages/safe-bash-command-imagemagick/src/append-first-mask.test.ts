import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI append mask regressions.
const mask = Buffer.concat([Buffer.from("P5\n2 3\n255\n"), Buffer.from([255, 0, 255, 0, 255, 0])]);
const cases = [
    { maskOption: "-read-mask", multiple: true, format: "%[fx:mean.r];", expected: "0;" },
    { maskOption: "-read-mask", multiple: true, format: "%[channels];", expected: "srgba 5.0;" },
    { maskOption: "-write-mask", multiple: true, format: "%[channels];", expected: "srgba 5.0;" },
    { maskOption: "", multiple: true, format: "%[fx:mean.r];", expected: "0.476078;" },
    { maskOption: "-read-mask", multiple: false, format: "%[channels];", expected: "srgba 5.0;" },
];

    it.each(cases)(`retains first-frame append masks: $maskOption $format multiple=$multiple, sync`, async ({ maskOption, multiple, format, expected }) => {
        const files = new Map([["mask.pgm", mask], ["out", Buffer.from("KEEP")]]);

        const args = ["(", "-size", "2x3", "xc:#8040c080", ...(maskOption ? [maskOption, "mask.pgm"] : []), ")",
            ...(multiple ? ["-size", "3x2", "xc:#30905040"] : []), "-append", "-format", format, "info:out"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("out")!;
        expect(new TextDecoder().decode(bytes)).toBe(expected);
    });

const input = Buffer.concat([Buffer.from("P6\n3 2\n255\n"), Buffer.from(Array.from({ length: 18 }, (_, i) => (i * 13 + 7) % 256))]);

    for (const append of ["-append", "+append"]) {
        it.each(["none", "first", "second", "clear"])(`${append} matches native read-mask statistics for %s mask, sync`, async (maskPosition) => {
            const files = new Map([["in.ppm", input]]);

            const args = ["(", "in.ppm", ...(maskPosition === "first" || maskPosition === "clear" ? ["-read-mask", "xc:white"] : []), ")",
                "(", "in.ppm", "-crop", "1x1+1+0", "+repage", ...(maskPosition === "second" ? ["-read-mask", "xc:white"] : []), ")",
                append, ...(maskPosition === "clear" ? ["+read-mask"] : []), "-format", "%[fx:mean.r]", "info:"];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toBe(maskPosition === "first" ? "0" : append === "-append" ? "0.515468" : "0.454902");
        });
    }
