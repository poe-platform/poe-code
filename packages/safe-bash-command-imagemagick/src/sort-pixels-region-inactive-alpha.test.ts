import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete RGBA8 rasters from ImageMagick 7.1.2-35 Q16-HDRI.
const cases = [
    { alpha: "Discrete", operations: ["-region", "1x1+1+0", "-sort-pixels", "+region"], expected: "800020ffff0000ff" },
    { alpha: "Deactivate", operations: ["-region", "1x1+1+0", "-sort-pixels", "+region"], expected: "800020ffff0000ff" },
    { alpha: "On", operations: ["-region", "1x1+1+0", "-sort-pixels", "+region"], expected: "80002080ff000080" },
    { alpha: "Off", operations: ["-region", "1x1+1+0", "-sort-pixels", "+region"], expected: "ff0000ffff0000ff" },
    { alpha: "Discrete", operations: ["-sort-pixels"], expected: "0000ffffff0000ff" },
    { alpha: "Discrete", operations: ["-region", "1x1+1+0", "+region"], expected: "ff0000ff0000ffff" },
];

    it.each(cases)(`sync: sorts retained $alpha alpha with $operations`, async ({ alpha, operations, expected }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["xc:#ff000080", "xc:#0000ff40", "+append", "-alpha", alpha, ...operations, "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
