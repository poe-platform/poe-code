import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: RGBA8 and big-endian CMYKA16.
const cases = [
    { background: "gray50", rgba: "7f7f7fff", cmyka: "0000000000008080ffff" },
    { background: "gray(127)", rgba: "7f7f7fff", cmyka: "0000000000008080ffff" },
    { background: "graya(50%,0.5)", rgba: "80808080", cmyka: "00000000000080008000" },
    { background: "#7f7f7f", rgba: "363636ff", cmyka: "000000000000c9aaffff" },
    { background: "rgb(127,127,127)", rgba: "363636ff", cmyka: "000000000000c9aaffff" },
    { background: "black", rgba: "000000ff", cmyka: "000000000000ffffffff" },
    { background: "white", rgba: "ffffffff", cmyka: "0000000000000000ffff" },
];

    for (const format of ["rgba", "cmyka"] as const) {
        it.each(cases)(`sync: CMYK splice preserves $background in ${format}`, async ({ background, rgba, cmyka }) => {
            const files = new Map<string, Uint8Array>();

            const argv = ["xc:#b2346680", "-colorspace", "CMYK", "-background", background, "-splice", "1x0+1+0",
                ...(format === "rgba" ? ["-colorspace", "sRGB", "-depth", "8"] : ["-depth", "16", "-endian", "MSB"]), `${format}:/out`];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stdout).toBe("");
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(format === "rgba" ? `b2346680${rgba}` : `0000b5366d4d4d4d8080${cmyka}`);
        });
    }
