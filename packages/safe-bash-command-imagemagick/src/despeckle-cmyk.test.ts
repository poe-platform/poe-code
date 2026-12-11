import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, complete -depth 8 rgba:- output.
const cases = [
    { space: "CMYK", selection: ["-channel", "K"], rgba: "3a4b7080" },
    { space: "CMYK", selection: ["-channel", "R"], rgba: "38406080" },
    { space: "CMYK", selection: [], rgba: "41527070" },
    { space: "CMYK", selection: ["-channel", "A"], rgba: "32406070" },
    { space: "sRGB", selection: ["-channel", "R"], rgba: "22406080" },
];

it.each(cases)(`despeckles native $space channels $selection (sync)`, async ({ space, selection, rgba }) => {
    const files = new Map<string, Uint8Array>();

    const tokens = ["xc:#32406080", "-colorspace", space, ...selection, "-despeckle", "+channel",
        "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

    const result = runConvertCliSync(tokens, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(rgba);
});
