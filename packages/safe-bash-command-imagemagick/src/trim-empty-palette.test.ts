import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: only an empty trim changes storage class.

    it.each([
        { operations: ["-trim"], expected: "DirectClass sRGB Alpha|1x1", warning: true },
        { operations: ["-trim", "-cycle", "1"], expected: "1x1", warning: true },
        { operations: [], expected: "PseudoClass sRGB |3x2", warning: false },
        { operations: ["-bordercolor", "white", "-border", "1", "-type", "Palette", "-trim"], expected: "PseudoClass sRGB |3x2", warning: false },
    ])(`sync: preserves storage class through $operations`, async ({ operations, expected, warning }) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["-size", "3x2", "xc:red", "-type", "Palette", ...operations, "-format", operations.includes("-cycle") ? "%wx%h" : "%r|%wx%h", "info:/out"];

        let stderr = "";
        const result = runMagickCliSync(argv, files);
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe(warning ? "magick: geometry does not contain image 'red'\n" : "");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
