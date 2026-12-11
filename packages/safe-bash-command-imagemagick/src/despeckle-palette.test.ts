import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: despeckle promotes palettes and drops undefined alpha.

    it.each([
        { source: "#345678", operations: ["-type", "Palette", "-despeckle"], expected: "DirectClass sRGB |srgb  3.0" },
        { source: "#34567880", operations: ["-type", "Palette", "-despeckle"], expected: "DirectClass sRGB |srgb  3.0" },
        { source: "#34567880", operations: ["-type", "Palette", "-despeckle", "-alpha", "activate"], expected: "24466800", raw: true },
        { source: "#345678", operations: ["-type", "Palette"], expected: "PseudoClass sRGB |srgb  4.0" },
        { source: "#345678", operations: ["-despeckle"], expected: "DirectClass sRGB |srgb  3.0" },
    ])(`sync: $source $operations`, async ({ source, operations, expected, raw }) => {
        const args = [`xc:${source}`, ...operations, ...(raw ? ["-depth", "8", "rgba:-"] : ["-format", "%r|%[channels]", "info:"])];

        const stdout: Uint8Array[] = [];
        let stderr = "";
        let exitCode: number;
        {
            const files = new Map<string, Uint8Array>();
            const result = runMagickCliSync(args, files);
            exitCode = result.exitCode;
            stderr = result.stderr;
            stdout.push(result.stdoutBytes ?? new TextEncoder().encode(result.stdout));
        }
        expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
        expect(Buffer.concat(stdout).toString(raw ? "hex" : "utf8")).toBe(expected);
    });
