import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.from("d03090802070b0ff603020ff20a040ff1020c080603020ffd0309080a0101080", "hex");

// Native ImageMagick 7.1.2-35 Q16-HDRI outputs, including pre-extraction controls.

    it.each([
        { operations: ["-colors", "4", "-unique-colors"], expected: "DirectClass sRGB Alpha|srgba 4.0|4;" },
        { operations: ["-type", "PaletteAlpha", "-unique-colors"], expected: "DirectClass sRGB Alpha|srgba 4.0|6;" },
        { operations: ["-colors", "4"], expected: "PseudoClass sRGB Alpha|srgba 5.0|4;" },
        { operations: ["-type", "PaletteAlpha"], expected: "PseudoClass sRGB Alpha|srgba 5.0|6;" },
        { operations: ["-unique-colors"], expected: "DirectClass sRGB Alpha|srgba 4.0|6;" },
    ])(`reports storage class and channels after $operations (sync)`, async ({ operations, expected }) => {
        const files = new Map<string, Uint8Array>([["/in.raw", input], ["/out", Buffer.from("KEEP")]]);

        const args = ["-size", "4x2", "-depth", "8", "rgba:/in.raw", ...operations, "-format", "%r|%[channels]|%k;", "info:/out"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
