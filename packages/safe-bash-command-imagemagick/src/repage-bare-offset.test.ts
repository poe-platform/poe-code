import { expect, it } from "vitest";

import { parseMagickGeometry, runMagickCliSync } from "./index.js";

it.each([
    ["3x2+1+", false],
    ["3x2+1-", false],
    ["3x2+1", false],
    ["3x2+1+0", true],
    ["3x2+1+2+", true],
    ["3x2+1e+2+", false],
] as const)("recognizes whether %s supplies a Y ordinate", (geometry, hasYOffset) => {
    expect(parseMagickGeometry(geometry).hasYOffset).toBe(hasYOffset);
});

// ImageMagick 7.1.2-35 preserves Y for an omitted ordinate, including a bare sign.

    it.each([
        ["3x2+1+", "3x2|3x2+1+1;"],
        ["3x2+1-", "3x2|3x2+1+1;"],
        ["3x2+1", "3x2|3x2+1+1;"],
        ["3x2+1+0", "3x2|3x2+1+0;"],
        ["3x2+1+2+", "3x2|3x2+1+2;"],
        ["3x2+1+!", "3x2|3x2+2+1;"],
        ["3x2 +1+ ", "3x2|3x2+1+1;"],
    ])(`sync: repages a cropped image with %s`, async (geometry, expected) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["-size", "4x3", "xc:red", "-crop", "3x2+1+1", "-repage", geometry,
            "-format", "%wx%h|%g;", "info:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
