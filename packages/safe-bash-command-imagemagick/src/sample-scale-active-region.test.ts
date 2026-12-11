import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, complete row-major RGBA8 output.

    for (const operation of ["-sample", "-scale"]) for (const format of ["rgba", "PNG32"]) {
        it.each([
            { name: "reduced", before: ["-region", "1x1+1+0"], geometry: "2x1!", after: [], expected: "00000000".repeat(2) },
            { name: "enlarged", before: ["-region", "1x1+1+0"], geometry: "4x2!", after: [], expected: "00000000".repeat(8) },
            { name: "later edit", before: ["-region", "1x1+1+0"], geometry: "2x1!", after: ["-negate"], expected: "ffffff00".repeat(2) },
            { name: "cleared region", before: ["-region", "1x1+1+0"], geometry: "2x1!", after: ["+region"], expected: "000000ff".repeat(2) },
            { name: "unmasked", before: [], geometry: "2x1!", after: [], expected: "ff0000ff".repeat(2) },
        ])(`sync: ${operation} active region ${format} $name`, async ({ before, geometry, after, expected }) => {
            const files = new Map<string, Uint8Array>();

            const args = ["-size", "3x2", "xc:red", ...before, operation, geometry, ...after, "-depth", "8", `${format}:/out`];

            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(format === "rgba" ? output : decodeImage(output).data).toString("hex")).toBe(expected);
        });
    }
