import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: associate unclamped RGB with alpha before dithering.
const multiply = ["-channel", "RGB", "-evaluate", "Multiply", "4", "+channel"];

    for (const format of ["rgba", "PNG32"]) {
        it.each([
            { before: multiply, dither: "FloydSteinberg", expected: "00008080" },
            { before: multiply, dither: "Riemersma", expected: "00008080" },
            { before: multiply, dither: "None", expected: "80ffff80" },
            { before: [...multiply, "-clamp"], dither: "FloydSteinberg", expected: "00000080" },
            { before: [], dither: "FloydSteinberg", expected: "00000080" }
        ])(`sync: ${format} posterize $dither after $before`, async ({ before, dither, expected }) => {

            const files = new Map<string, Uint8Array>();
            const argv = ["-seed", "42", "xc:#124c9e40", ...before, "-dither", dither,
                "-posterize", "3", "-depth", "8", `${format}:/out`];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(format === "PNG32" ? decodeImage(output).data : output).toString("hex")).toBe(expected);
        });
    }
