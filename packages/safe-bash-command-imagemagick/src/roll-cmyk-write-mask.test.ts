import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: compare the four ink samples, including black.
const mask = Buffer.concat([Buffer.from("P5\n3 1\n255\n"), Buffer.from([255, 0, 255])]);
const cases = [
    { name: "write mask", before: ["-write-mask", "/mask.pgm"], after: ["+write-mask"], expected: "ca6500a9ca6500a900224401" },
    { name: "equivalent region", before: ["-region", "1x1+1+0"], after: ["+region"], expected: "ca6500a9ca6500a900224401" },
    { name: "unmasked", before: [], after: [], expected: "00224401ca6500a9542a0030" },
    { name: "cleared mask", before: ["-write-mask", "/mask.pgm", "+write-mask"], after: [], expected: "00224401ca6500a9542a0030" },
];

    it.each(cases)(`preserves protected CMYK roll pixels: $name (sync)`, async ({ before, after, expected }) => {
        const files = new Map([["/mask.pgm", mask]]);

        const args = ["xc:#123456", "xc:#8badcf", "xc:#fedcba", "+append", "-colorspace", "CMYK",
            ...before, "-roll", "+1+0", ...after, "-depth", "8", "cmyk:/out"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
