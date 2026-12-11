import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: Mean retains a zero-valued read mask.
const mask = Buffer.concat([Buffer.from("P5\n2 1\n255\n"), Buffer.from([0, 255])]);
const cases = [
    { name: "read mask on second input", masked: true, clear: false, expected: "0" },
    { name: "unmasked control", masked: false, clear: false, expected: "0.439216" },
    { name: "pixels after clearing mask", masked: true, clear: true, expected: "705068b7705068b7" },
];

    it.each(cases)(`matches native sequence Mean: $name, sync`, async ({ masked, clear, expected }) => {
        const files = new Map([["mask.pgm", mask], ["out", Buffer.from("KEEP")]]);

        const argv = ["(", "-size", "2x1", "xc:#2060b080", ")", "(", "-size", "2x1", "xc:#c04020ed",
            ...(masked ? ["-read-mask", "mask.pgm"] : []), ")", "-evaluate-sequence", "Mean",
            ...(clear ? ["+read-mask", "-depth", "8", "rgba:out"] : ["-format", "%[fx:mean.r]", "info:out"])];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString(clear ? "hex" : "utf8")).toBe(expected);
    });
