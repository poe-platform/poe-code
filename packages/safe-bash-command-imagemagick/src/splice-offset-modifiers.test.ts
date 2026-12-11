import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: modifiers preserve both dimensions and pixel offsets.
const cases = [
    ...["!", "^", "<", ">", "@", "#"].flatMap(modifier => [
        `1x1+1${modifier}+1`, `1x1${modifier}+1+1`,
    ]).map(geometry => ({ geometry, dimensions: "4x2", hex: "123456ff00008badcffedcbaff0000ff0000ff0000ff0000" })),
    ...["1x0+50%+0", "1x0%+50+0"].map(geometry => ({
        geometry, dimensions: "3x1", hex: "1234568badcffedcba",
    })),
    ...["50x100+1%+1", "50x100%+1+1"].map(geometry => ({
        geometry, dimensions: "5x2", hex: "123456ff0000ff00008badcffedcbaff0000ff0000ff0000ff0000ff0000",
    })),
    ...["4x2+1>+1", "4x2>+1+1"].map(geometry => ({
        geometry, dimensions: "6x2", hex: "ff0000ff0000ff0000ff0000ff0000ff0000ff0000ff0000ff00001234568badcffedcba",
    })),
];

    for (const format of ["rgb", "info"]) {
        it.each(cases)(`preserves splice modifiers between offsets (sync, ${format}): $geometry`, async ({ geometry, dimensions, hex }) => {
            const files = new Map<string, Uint8Array>();

            const argv = ["xc:#123456", "xc:#8badcf", "xc:#fedcba", "+append", "-background", "red",
                "-splice", geometry, "-depth", "8", "-format", "%wx%h", `${format}:-`];
            const stdout = new Uint8Array();

            const result = runMagickCliSync(argv, files);
            expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
            if (format === "info") {
                expect(result.stdout).toBe(dimensions);
            } else {
                expect(Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : stdout).toString("hex")).toBe(hex);
            }
        });
    }
