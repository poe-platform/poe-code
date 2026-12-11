import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference input and output.
const source = Buffer.concat([
    Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
    Buffer.from("3060b080a04020e0802050b0c01030607733bb90808020c0", "hex"),
]);

const cases = [
    { space: "HSL", shear: true, expected: "f9aae6ff" },
    { space: "Lab", shear: true, expected: "ff6747ff" },
    { space: "sRGB", shear: true, expected: "bdcce6ff" },
    { space: "HSL", shear: false, expected: "3060b080" },
    { space: "Lab", shear: false, expected: "3060b080" },
];

    it.each(cases)(`sync: shears working $space channels: $shear`, async ({ space, shear, expected }) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map<string, Uint8Array>([["/in.pam", source], ["/out", keep]]);

        const args = ["/in.pam", "-colorspace", space, ...(shear ? ["-shear", "20x0"] : []), "-colorspace", "sRGB", "-crop", "1x1+0+0", "+repage", "-depth", "8", "rgba:/out"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
