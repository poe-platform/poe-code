import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, MSB RGBA16 output.
const cases = [
    { name: "Q16 single-color mean", colors: ["#202030304040", "#202130304040", "#803040304040"], operations: ["+dither", "-colors", "1"], expected: "402635854040ffff402635854040ffff402635854040ffff" },
    { name: "Q16 two-color palette", colors: ["#202030304040", "#202130304040", "#803040304040"], operations: ["+dither", "-colors", "2"], expected: "202130304040ffff202130304040ffff803040304040ffff" },
    { name: "Q16 unreduced palette", colors: ["#202030304040", "#202130304040", "#803040304040"], operations: ["+dither", "-colors", "8"], expected: "202130304040ffff202130304040ffff803040304040ffff" },
    { name: "linear RGB palette", colors: ["#b03010", "#302010", "#505080", "#a07070", "#d0d020"], operations: ["-colorspace", "RGB", "+dither", "-colors", "2", "-colorspace", "sRGB"], expected: "82ae4bed581dffff82ae4bed581dffff82ae4bed581dffff82ae4bed581dffffd0d0d0d02020ffff" },
    { name: "Q16 input control", colors: ["#202030304040", "#202130304040", "#803040304040"], operations: [], expected: "202030304040ffff202130304040ffff803040304040ffff" },
    { name: "linear RGB control", colors: ["#b03010", "#302010", "#505080", "#a07070", "#d0d020"], operations: ["-colorspace", "RGB", "-colorspace", "sRGB"], expected: "b0b030301010ffff303020201010ffff505050508080ffffa0a070707070ffffd0d0d0d02020ffff" },
    { name: "reduced alpha", colors: ["#00000080", "#000000ff"], operations: ["-colors", "1"], expected: "000000000000c040000000000000c040" },
    { name: "reduced RGB", colors: ["#101010", "#111111"], operations: ["-colors", "1"], expected: "109110911091ffff109110911091ffff" },
    { name: "negated reduced alpha", colors: ["#00000080", "#000000ff"], operations: ["-colors", "1", "-negate"], expected: "ffffffffffff3fc0ffffffffffff3fc0" },
    { name: "unreduced alpha", colors: ["#00000080", "#000000ff"], operations: [], expected: "0000000000008080000000000000ffff" },
    { name: "unreduced RGB", colors: ["#101010", "#111111"], operations: [], expected: "101010101010ffff111111111111ffff" },
];

for (const height of [1, 513]) {
    it.each(cases)(`sync, ${height} rows: preserves sub-byte precision for $name`, async ({ colors, operations, expected }) => {
        const files = new Map([["out", Buffer.from("KEEP")]]);

        const argv = [...(height === 1 ? [] : ["-size", `1x${height}`]), ...colors.map(color => `xc:${color}`), "+append", ...operations, "-depth", "16", "-endian", "MSB", "rgba:out"];

        const result = runConvertCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected.repeat(height));
    });
}
