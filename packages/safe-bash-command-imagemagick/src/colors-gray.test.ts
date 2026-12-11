import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI classifies an achromatic reduced palette as Gray.

    it.each([
        { name: "gray palette metadata", colors: ["#101010", "#dddddd"], options: ["-colors", "2", "-format", "%r|%[channels]|%k;", "info:/out"], expected: "PseudoClass Gray |gray  2.0|2;", encoding: "utf8" },
        { name: "unreduced gray metadata", colors: ["#101010", "#dddddd"], options: ["-format", "%r|%[channels]|%k;", "info:/out"], expected: "DirectClass sRGB |srgb  3.0|2;", encoding: "utf8" },
        { name: "gray palette pixels", colors: ["#101010", "#dddddd"], options: ["-colors", "2", "-depth", "8", "rgba:/out"], expected: "101010ffddddddff", encoding: "hex" },
        { name: "colored palette metadata", colors: ["#110011", "#ee00ee"], options: ["-colors", "2", "-format", "%r|%[channels]|%k;", "info:/out"], expected: "PseudoClass sRGB |srgb  4.0|2;", encoding: "utf8" }
    ] as const)(`sync preserves native $name`, async ({ colors, options, expected, encoding }) => {
        const files = new Map<string, Uint8Array>([["/out", Buffer.from("KEEP")]]);

        const args = [...colors.map(color => `xc:${color}`), "+append", ...options];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        const output = files.get("/out")!;
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        expect(Buffer.from(output).toString(encoding)).toBe(expected);
    });
