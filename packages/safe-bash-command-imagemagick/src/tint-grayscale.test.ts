import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, starting with xc:#4080a080.
const tint = ["-fill", "#bf6050", "-tint", "60%"];
const cases = [
    ...["Gray", "LinearGray"].flatMap(space => [
        { name: `${space} colored tint metadata`, operations: ["-colorspace", space, ...tint], info: true, expected: "sRGB" },
        { name: `${space} neutral tint metadata`, operations: ["-colorspace", space, "-fill", "gray50", "-tint", "60%"], info: true, expected: space },
    ]),
    { name: "LinearGray colored tint", operations: ["-colorspace", "LinearGray", ...tint], info: false, expected: "300d0780" },
    { name: "LinearGray colored tint then sRGB", operations: ["-colorspace", "LinearGray", ...tint, "-colorspace", "sRGB"], info: false, expected: "300d0780" },
    { name: "untinted LinearGray then sRGB", operations: ["-colorspace", "LinearGray", "-colorspace", "sRGB"], info: false, expected: "79797980" },
];

    it.each(cases)(`sync: matches native $name`, async ({ operations, info, expected }) => {
        const files = new Map<string, Uint8Array>();

        const target = "/out";
        const argv = ["xc:#4080a080", ...operations,
            ...(info ? ["-format", "%[colorspace]", `info:${target}`] : ["-depth", "8", `rgba:${target}`])];

        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString(info ? "utf8" : "hex")).toBe(expected);
    });
